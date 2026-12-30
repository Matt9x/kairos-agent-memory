package io.kairos.ide;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.openapi.application.PathManager;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;

/** Only a user-owned IDE profile can opt in a physical root. Never read workspace settings. */
record Settings(Path root, Path node, Path python, Path host, Path db, String intent) {
    static Path profile() {
        return PathManager.getConfigDir().resolve("kairos-host.json");
    }

    private static Path existing(String raw) throws IOException {
        if (raw.startsWith("\\\\") || raw.startsWith("//")) throw new IOException("No network paths");
        Path p = Path.of(raw);
        if (!p.isAbsolute()) throw new IOException("Absolute path required");
        return p.toRealPath();
    }

    private static Path tool(JsonObject data, String field, Path root, String name) throws IOException {
        Path entry = existing(data.get(field).getAsString());
        String file = entry.getFileName().toString().toLowerCase(Locale.ROOT);
        if (!Files.isRegularFile(entry) || entry.startsWith(root) || !file.matches(name)) {
            throw new IOException("Invalid external tool");
        }
        return entry;
    }

    static Settings read(Path projectRoot) {
        try {
            Path profile = profile();
            if (!Files.isRegularFile(profile) || Files.isSymbolicLink(profile) ||
                    Files.size(profile) > 32768) return null;
            Path root = existing(projectRoot.toString());
            if (profile.toRealPath().startsWith(root) || !Files.isDirectory(root)) return null;
            JsonObject data = JsonParser.parseString(Files.readString(profile)).getAsJsonObject();
            if (!data.get("enabled").isJsonPrimitive() || !data.getAsJsonPrimitive("enabled").isBoolean() ||
                    !data.get("enabled").getAsBoolean()) return null;
            boolean allowed = false;
            for (JsonElement entry : data.getAsJsonArray("worktrees")) {
                try {
                    if (existing(entry.getAsString()).equals(root)) allowed = true;
                } catch (IOException unavailable) {
                    // An unplugged drive must not enable a different root.
                }
            }
            if (!allowed) return null;
            Path folder = existing(data.get("storeDirectory").getAsString());
            if (!Files.isDirectory(folder) || folder.startsWith(root)) return null;
            String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(root.toString().getBytes(StandardCharsets.UTF_8)));
            Path db = folder.resolve(hash + ".sqlite");
            for (String suffix : new String[] {"", "-wal", "-shm", "-journal"}) {
                if (Files.isSymbolicLink(Path.of(db + suffix))) return null;
            }
            String intent = data.has("intent") ? data.get("intent").getAsString() : "adapt";
            if (!"adapt".equals(intent) && !"repeat".equals(intent)) return null;
            return new Settings(root, tool(data, "node", root, "node(\\.exe)?"),
                    tool(data, "python", root, "python([0-9]+(\\.[0-9]+)?)?(\\.exe)?"),
                    tool(data, "host", root, "bin\\.js"), db, intent);
        } catch (Exception malformed) {
            return null;
        }
    }
}
