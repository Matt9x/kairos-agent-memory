package io.kairos.ide;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** One serialized, long-lived local host per project. No shell, network, raw replies or log forwarding. */
final class LocalHost implements AutoCloseable {
    private static final Set<String> KEEP = Set.of("SYSTEMROOT","WINDIR","SYSTEMDRIVE","TEMP","TMP","LANG","LC_ALL");
    private final ScheduledExecutorService timeout;
    private final AtomicReference<Process> process = new AtomicReference<>();
    private final AtomicBoolean closed = new AtomicBoolean();
    private Settings active;
    private BufferedReader in;
    private BufferedWriter out;
    private long sequence;

    LocalHost(ScheduledExecutorService timeout) { this.timeout = timeout; }

    private Process connect(Settings options) throws IOException {
        if (closed.get()) throw new IOException("Closed");
        Process existing = process.get();
        if (existing != null && existing.isAlive() && options.equals(active)) return existing;
        disconnect();
        ProcessBuilder builder = new ProcessBuilder(options.node().toString(), options.host().toString(),
                "--repo", options.root().toString(), "--db", options.db().toString(),
                "--python", options.python().toString());
        builder.directory(options.host().getParent().toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().keySet().removeIf(key -> !KEEP.contains(key.toUpperCase(Locale.ROOT)));
        Process p = builder.start();
        process.set(p);
        if (closed.get()) { disconnect(); throw new IOException("Closed"); }
        active = options;
        in = p.inputReader(StandardCharsets.UTF_8);
        out = p.outputWriter(StandardCharsets.UTF_8);
        return p;
    }

    // Called only by the project worker, never on the IDE event thread.
    JsonObject request(Settings opts, String method, JsonObject args) throws IOException {
        Process p = connect(opts);
        var watchdog = timeout.schedule(() -> stop(p), 15, TimeUnit.SECONDS);
        try {
            String id = Long.toString(++sequence);
            JsonObject question = new JsonObject();
            question.addProperty("id", id);
            question.addProperty("method", method);
            question.add("params", args);
            out.write(question.toString());
            out.write('\n');
            out.flush();
            StringBuilder buffer = new StringBuilder();
            for (;;) {
                int c = in.read();
                if (c < 0 || buffer.length() > 32768) throw new IOException("Invalid response");
                if (c == '\n') break;
                buffer.append((char)c);
            }
            JsonObject envelope = JsonParser.parseString(buffer.toString()).getAsJsonObject();
            if (!id.equals(envelope.get("id").getAsString()) ||
                    !envelope.getAsJsonPrimitive("ok").isBoolean() || !envelope.get("ok").getAsBoolean() ||
                    process.get() != p) throw new IOException("Host rejected the request");
            JsonObject result = envelope.getAsJsonObject("result");
            if (!args.get("key").getAsString().equals(result.get("key").getAsString())) {
                throw new IOException("Mismatched record");
            }
            return result;
        } catch (IOException | RuntimeException ex) {
            stop(p);
            throw new IOException("Local Kairos host unavailable");
        } finally {
            watchdog.cancel(false);
        }
    }

    private void stop(Process p) {
        if (process.compareAndSet(p, null)) {
            p.descendants().forEach(ProcessHandle::destroy);
            p.destroyForcibly();
        }
    }

    void disconnect() {
        Process p = process.get();
        if (p != null) stop(p);
    }

    @Override public void close() {
        closed.set(true);
        disconnect();
    }
}
