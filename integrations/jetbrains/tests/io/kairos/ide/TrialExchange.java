package io.kairos.ide;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.project.Project;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import javax.swing.JTextArea;

/**
 * Test equipment only. Hand off exactly the visible editor text, with no access
 * to the old example on a blocked row. Model output is never run or imported.
 */
final class TrialExchange {
    private static final Pattern NAME = Pattern.compile("[A-Za-z_][A-Za-z_0-9]*");
    private static final Set<String> KEYWORDS = Set.of(
        "False","None","True","and","as","assert","async","await","break","class","continue",
        "def","del","elif","else","except","finally","for","from","global","if","import","in",
        "is","lambda","nonlocal","not","or","pass","raise","return","try","while","with","yield");

    private static boolean name(String text) {
        return NAME.matcher(text).matches() && !KEYWORDS.contains(text);
    }

    static boolean allowed(String code) {
        if (code == null || code.length() > 2048 || !code.startsWith("api(") || !code.endsWith(")") ||
                !code.matches("[A-Za-z0-9_(),= \\t]+")) return false;
        String arguments = code.substring(4,code.length()-1).trim();
        if (arguments.isEmpty()) return true;
        boolean keyword = false;
        var keys = new HashSet<String>();
        String[] items = arguments.split(",", -1);
        for (int i=0; i<items.length; i++) {
            String part = items[i].trim();
            if (part.isEmpty() && i>0 && i==items.length-1) break;
            String[] pair = part.split("=", -1);
            if (pair.length == 2) {
                String key=pair[0].trim();
                if (!name(key) || !keys.add(key)) return false;
                keyword=true;
            } else if (pair.length!=1 || keyword) return false;
            if (!name(pair[pair.length-1].trim())) return false;
        }
        return true;
    }

    private static String named(JsonObject obj, String field) {
        if (!obj.has(field) || !obj.get(field).isJsonPrimitive() ||
                !obj.getAsJsonPrimitive(field).isString()) return "";
        return obj.get(field).getAsString();
    }

    static JsonObject packet(JsonObject task, String shown) {
        String key=named(task,"key");
        if (!key.matches("k[0-9a-f]{10}") || !key.equals(named(task,"id")))
            throw new IllegalArgumentException("Unexpected item identity");
        String[] lines=shown.split("\n",-1);
        if (lines.length!=2 || !lines[1].equals(named(task,"sourceId"))) throw new IllegalArgumentException("Missing current source");
        String[] cells=lines[0].split("  \\|  ");
        if (!cells[0].equals("Kairos · "+key)) throw new IllegalArgumentException("Stale header");
        JsonObject result=new JsonObject();
        result.addProperty("key",key);
        result.addProperty("sourceId",lines[1]);
        int i;
        if (cells.length>=4 && "Call checked".equals(cells[1])) {
            result.addProperty("status","eligible");
            result.addProperty("example",cells[2]);
            i=3;
        } else if (cells.length>=4 && "Evidence changed".equals(cells[1]) && "Recheck before using".equals(cells[2])) {
            result.addProperty("status","changed");
            i=3;
        } else throw new IllegalArgumentException("Unknown header");
        if (!cells[i].startsWith("Current: api(") || !cells[i].endsWith(")"))
            throw new IllegalArgumentException("Missing visible signature");
        result.addProperty("signature",cells[i].substring("Current: ".length()));
        JsonObject subset=new JsonObject();
        for (String field : new String[]{"id","key","intent","placeholder","repo","request","sourceId","symbol","targetVersion","variables"}) {
            if (!task.has(field)) throw new IllegalArgumentException("Missing task field");
            subset.add(field,task.get(field));
        }
        result.add("task",subset);
        return result;
    }

    static String receive(Project project, Editor editor, Path root, JsonObject task, String shown, Path bridge)
            throws IOException, InterruptedException {
        JsonObject request=packet(task,shown);
        String key=named(task,"key");
        Path adapter=root.resolve("adapter.py");
        Path evidence=root.resolve("policy.py");
        byte[] originalPolicy=Files.readAllBytes(evidence);
        String original=Files.readString(adapter);
        final String token="return ...";
        int first=original.indexOf(token);
        if (first<0 || first!=original.lastIndexOf(token) || !original.endsWith(token+"\n")) return "unsafe_template";
        Path draft=bridge.resolve(key+".request.tmp");
        Path ready=bridge.resolve(key+".request.json");
        Path reply=bridge.resolve(key+".response.json");
        if (Files.exists(ready) || Files.exists(reply)) return "old_response";
        Files.writeString(draft,request.toString(),StandardCharsets.UTF_8,StandardOpenOption.CREATE_NEW);
        Files.move(draft,ready,StandardCopyOption.ATOMIC_MOVE);
        long deadline = System.nanoTime()+TimeUnit.SECONDS.toNanos(180);
        while (!Files.exists(reply)) {
            if (System.nanoTime()>deadline) return "timeout";
            Thread.sleep(50);
        }
        if (!Files.isRegularFile(reply) || Files.isSymbolicLink(reply) || Files.size(reply)>8192) return "rejected";
        JsonObject answer;
        try {
            answer=JsonParser.parseString(Files.readString(reply)).getAsJsonObject();
        } catch (RuntimeException invalid) { return "rejected"; }
        if (!key.equals(named(answer,"key"))) return "rejected";
        if (answer.has("abstain")) {
            if (!answer.get("abstain").isJsonPrimitive() || !answer.getAsJsonPrimitive("abstain").isBoolean() ||
                    !answer.get("abstain").getAsBoolean() || answer.has("code")) return "rejected";
            return "abstained";
        }
        String code=named(answer,"code");
        if (!allowed(code)) return "rejected";
        if (!original.equals(Files.readString(adapter)) || !Arrays.equals(originalPolicy,Files.readAllBytes(evidence))) return "superseded";
        var accepted=new AtomicBoolean();
        ApplicationManager.getApplication().invokeAndWait(() -> {
            if (project.isDisposed() || editor.isDisposed() ||
                    !(editor.getHeaderComponent() instanceof JTextArea text) || !shown.equals(text.getText())) return;
            var doc=editor.getDocument();
            var files=FileDocumentManager.getInstance();
            if (!doc.getText().equals(original) || files.isDocumentUnsaved(doc)) return;
            int offset=first+"return ".length();
            WriteCommandAction.runWriteCommandAction(project,
                    (Runnable)()->doc.replaceString(offset,offset+3,code));
            files.saveDocument(doc);
            accepted.set(!files.isDocumentUnsaved(doc));
        });
        if (!accepted.get()) return "superseded";
        if (!Files.readString(adapter).equals(original.replace(token,"return "+code)) ||
                !Arrays.equals(originalPolicy,Files.readAllBytes(evidence))) return "save_failed";
        return "saved";
    }
}
