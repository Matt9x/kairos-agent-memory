package io.kairos.ide;

import com.google.gson.JsonObject;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.util.TextRange;
import java.util.regex.Pattern;

/** A marker wins over a full selected call, then an identifier under the caret. */
final class Evidence {
    private static final Pattern MARKER = Pattern.compile("^\\s*#\\s*kairos:\\s*([A-Za-z_]\\w{0,95})\\s*$");
    private static final Pattern CALL = Pattern.compile("(?<![\\w])([A-Za-z_]\\w{0,95})\\s*\\(");
    private static final Pattern EXAMPLE = Pattern.compile("([A-Za-z_]\\w*)[ \\t]*\\([A-Za-z_0-9,= \\t]*\\)");
    static String key(Editor editor) {
        Document document = editor.getDocument();
        if (document.getTextLength() == 0) return null;
        String first = line(document, 0);
        var marker = MARKER.matcher(first);
        if (marker.matches()) return marker.group(1);
        // A rightward selection leaves the caret *after* the closing parenthesis.
        // Use the normalized selection range, irrespective of the drag direction.
        String selection = selectedCall(editor);
        if (selection != null) {
            var match = EXAMPLE.matcher(selection);
            if (match.matches() && match.group(1).length() <= 96) return match.group(1);
        }
        int offset = editor.getCaretModel().getOffset();
        int row = document.getLineNumber(offset);
        int here = offset - document.getLineStartOffset(row);
        var matcher = CALL.matcher(line(document, row));
        while (matcher.find()) {
            if (here >= matcher.start(1) && here <= matcher.end()) return matcher.group(1);
        }
        return null;
    }

    private static String line(Document doc, int row) {
        int start = doc.getLineStartOffset(row);
        int end = doc.getLineEndOffset(row);
        return end - start <= 2048 ? doc.getText(new TextRange(start,end)) : "";
    }

    static boolean isExample(String text) {
        return text != null && text.length() <= 2048 && EXAMPLE.matcher(text).matches();
    }

    static String selectedCall(Editor editor) {
        var selection = editor.getSelectionModel();
        if (!selection.hasSelection() || editor.getCaretModel().getCaretCount() != 1) return null;
        int start = selection.getSelectionStart();
        int end = selection.getSelectionEnd();
        if (end <= start || end - start > 2048) return null;
        Document doc = editor.getDocument();
        if (doc.getLineNumber(start) != doc.getLineNumber(end)) return null;
        String raw = doc.getText(new TextRange(start, end));
        if (start > 0 && !Character.isWhitespace(raw.charAt(0)) &&
                Character.isUnicodeIdentifierPart(doc.getCharsSequence().charAt(start - 1))) return null;
        String call = raw.trim();
        return isExample(call) ? call : null;
    }

    private static String field(JsonObject json, String name) {
        if (json == null || !json.has(name) || !json.get(name).isJsonPrimitive() ||
                !json.getAsJsonPrimitive(name).isString()) return "";
        String value = json.get(name).getAsString();
        if (value.length() > 4096 || value.codePoints().anyMatch(c -> Character.isISOControl(c)
                || Character.getType(c) == Character.FORMAT)) return "";
        return value;
    }

    // A changed/unavailable response cannot accidentally display the stored example.
    static String render(String key, JsonObject result) {
        if (!key.equals(field(result,"key"))) return null;
        String state = field(result, "status");
        if (state.equals("not_found") || state.equals("retired")) return null;
        String unavailable = "Kairos · " + key + "  |  Current evidence unavailable. Check the source.";
        if (!state.equals("eligible") && !state.equals("changed")) return unavailable;
        String source = field(result,"sourceId");
        if (!source.startsWith("symbol:")) return unavailable;
        var raw = result.get("evidence");
        String signature = "";
        if (raw != null && raw.isJsonObject()) {
            if (!source.equals(field(raw.getAsJsonObject(),"sourceId"))) return unavailable;
            signature = field(raw.getAsJsonObject(),"signature");
            if (!signature.startsWith("api(") || !signature.endsWith(")")) return unavailable;
        }
        String line;
        if (state.equals("eligible")) {
            String example = field(result,"example");
            if (!isExample(example)) return unavailable;
            line = "Call checked  |  " + example;
        } else {
            if (signature.isBlank()) return unavailable;
            line = "Evidence changed  |  Recheck before using";
        }
        if (!signature.isBlank()) line += "  |  Current: " + signature;
        if (result.has("flags") && result.get("flags").isJsonArray() && !result.getAsJsonArray("flags").isEmpty()) {
            line += "  |  Review defaults or deprecation";
        }
        return "Kairos · " + key + "  |  " + line + "\n" + source;
    }
}
