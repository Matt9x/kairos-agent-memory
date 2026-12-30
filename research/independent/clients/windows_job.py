"""Bound an isolated Windows CLI run and its stdio children to one job."""
from pathlib import Path
import subprocess


def execute(args: list[str], repo: Path, env: dict[str, str], prompt: str,
            timeout: int) -> tuple[int, bytes, bytes]:
    import ctypes
    from ctypes.wintypes import BOOL, DWORD, HANDLE, LPCWSTR, LPVOID

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = (LPVOID, LPCWSTR)
    kernel.CreateJobObjectW.restype = HANDLE
    kernel.AssignProcessToJobObject.argtypes = (HANDLE, HANDLE)
    kernel.AssignProcessToJobObject.restype = BOOL
    kernel.TerminateJobObject.argtypes = (HANDLE, DWORD)
    kernel.TerminateJobObject.restype = BOOL
    kernel.CloseHandle.argtypes = (HANDLE,)
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        with subprocess.Popen(
            args,
            cwd=repo, env=env, creationflags=subprocess.CREATE_NO_WINDOW,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        ) as proc:
            if not kernel.AssignProcessToJobObject(job, int(proc._handle)):
                error = ctypes.WinError(ctypes.get_last_error())
                proc.kill()
                raise error
            try:
                out, err = proc.communicate(prompt.encode("utf-8"), timeout=timeout)
                return proc.returncode, out, err
            except subprocess.TimeoutExpired:
                if not kernel.TerminateJobObject(job, 124):
                    proc.kill()
                out, err = proc.communicate(timeout=5)
                return 124, out, err
            finally:
                # End any surviving children of this one invocation only.
                kernel.TerminateJobObject(job, 124)
    finally:
        kernel.CloseHandle(job)
