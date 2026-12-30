"""Track only our new Windows job. No system-wide process enumeration."""
import ctypes as c
from ctypes.wintypes import BOOL, DWORD, HANDLE, LPCWSTR, LPVOID, LPWSTR
import os
from pathlib import Path
import subprocess

kernel = c.WinDLL("kernel32", use_last_error=True)


def function(name, result, *types):
    fn = getattr(kernel, name)
    fn.restype, fn.argtypes = result, types
    return fn


create = function("CreateJobObjectW", HANDLE, LPVOID, LPCWSTR)
assign = function("AssignProcessToJobObject", BOOL, HANDLE, HANDLE)
query = function("QueryInformationJobObject", BOOL, HANDLE, c.c_int, LPVOID, DWORD, c.POINTER(DWORD))
open_proc = function("OpenProcess", HANDLE, DWORD, BOOL, DWORD)
image = function("QueryFullProcessImageNameW", BOOL, HANDLE, DWORD, LPWSTR, c.POINTER(DWORD))
wait = function("WaitForSingleObject", DWORD, HANDLE, DWORD)
end = function("TerminateJobObject", BOOL, HANDLE, DWORD)
close = function("CloseHandle", BOOL, HANDLE)


class Pids(c.Structure):
    _fields_ = [("assigned", DWORD), ("count", DWORD), ("pids", c.c_size_t * 128)]


class Job:
    def __init__(self, node):
        self.node = Path(node)
        self.job = create(None, None)
        if not self.job:
            raise RuntimeError("job_create")
        self.nodes = {}
        self.cli = None
        self.observed = False
        self.server_exited = False
        self.cli_exited = False

    def observe(self):
        # Invoked while a provider request is active. Only inspect our own job.
        ids = Pids()
        if not query(self.job, 3, c.byref(ids), c.sizeof(ids), None):
            return
        for pid in ids.pids[:ids.count]:
            if pid == self.cli:
                self.observed = True
                continue
            if pid in self.nodes:
                continue
            proc = open_proc(0x100000 | 0x1000, False, pid)  # SYNCHRONIZE + LIMITED_QUERY
            if not proc:
                continue
            try:
                size = DWORD(32768)
                path = c.create_unicode_buffer(size.value)
                if image(proc, 0, path, c.byref(size)) and os.path.samefile(path.value, self.node):
                    self.nodes[pid] = proc
            except OSError:
                pass
            finally:
                if pid not in self.nodes:
                    close(proc)

    def execute(self, argv, cwd, env, prompt):
        with subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW) as proc:
            self.cli = proc.pid
            if not assign(self.job, int(proc._handle)):
                proc.kill()
                raise RuntimeError("job_assign")
            try:
                out, err = proc.communicate(prompt.encode("utf-8"), timeout=40)
                return proc.returncode, out, err
            except subprocess.TimeoutExpired:
                if not end(self.job, 124):
                    proc.kill()
                out, err = proc.communicate(timeout=5)
                return 124, out, err
            finally:
                self.cli_exited = proc.poll() is not None
                end(self.job, 124)

    def finish(self):
        self.server_exited = bool(self.nodes) and all(wait(h, 1500) == 0 for h in self.nodes.values())
        for h in self.nodes.values():
            close(h)
        close(self.job)
        return {"observedCli": self.observed, "cliExited": self.cli_exited,
                "observedNodeChildren": len(self.nodes), "nodeChildrenExited": self.server_exited}
