package io.kairos.ide;

import com.google.gson.JsonObject;
import com.intellij.ide.trustedProjects.TrustedProjects;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import java.nio.file.Files;

/** Commands deliberately store only short, explicitly selected call examples. */
public final class EvidenceActions {
    private EvidenceActions() {}
    private abstract static class Base extends DumbAwareAction {
        @Override public ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }
        @Override public void update(AnActionEvent e) {
            var p = e.getProject();
            e.getPresentation().setEnabledAndVisible(p != null && !p.isDisposed() &&
                    TrustedProjects.isProjectTrusted(p) && Files.isRegularFile(Settings.profile()));
        }
        @Override public final void actionPerformed(AnActionEvent e) {
            var p = e.getProject();
            var editor = e.getData(CommonDataKeys.EDITOR);
            if (p == null || p.isDisposed() || editor == null || editor.isDisposed() || editor.getProject()!=p ||
                    !TrustedProjects.isProjectTrusted(p) || !Files.isRegularFile(Settings.profile())) return;
            var key = Evidence.key(editor);
            if (key == null) {
                Messages.showInfoMessage(p, "Select a full call, place the caret on its name, or add # kairos: functionName on the first line.", "Kairos");
                return;
            }
            perform(p, editor, key);
        }
        abstract void perform(Project p,Editor editor,String key);
    }

    // A modal dialog can run nested UI events. Never apply an earlier decision
    // to another selection, even when both selections resolve to the same key.
    private record DialogTarget(long stamp, int start, int end, int caret) {
        static DialogTarget capture(Editor editor) {
            var selection = editor.getSelectionModel();
            return new DialogTarget(editor.getDocument().getModificationStamp(),
                    selection.getSelectionStart(), selection.getSelectionEnd(), editor.getCaretModel().getOffset());
        }
        boolean unchanged(Project project, Editor editor) {
            return !project.isDisposed() && !editor.isDisposed() && equals(capture(editor));
        }
    }

    public static final class Refresh extends Base {
        @Override void perform(Project project,Editor editor,String key) {
            project.getService(ProjectSession.class).refresh();
        }
    }

    public static final class Remember extends Base {
        @Override void perform(Project project, Editor editor, String key) {
            String selected = Evidence.selectedCall(editor);
            if (selected == null) {
                Messages.showInfoMessage(project, "Select a one-line variable-only Python call before remembering it.", "Kairos");
                return;
            }
            DialogTarget target = DialogTarget.capture(editor);
            String source = Messages.showInputDialog(project,
                    "Store the selected example locally under " + key +
                    ". Enter its exact source, e.g. symbol:policy.py#quota", "Remember Call", null);
            if (source == null || source.isBlank() || !target.unchanged(project,editor) ||
                    !selected.equals(Evidence.selectedCall(editor))) return;
            var args = new JsonObject();
            args.addProperty("key",key);
            args.addProperty("sourceId",source.trim());
            args.addProperty("example",selected);
            project.getService(ProjectSession.class).mutate(editor,"remember",args);
        }
    }

    public static final class Retire extends Base {
        @Override void perform(Project project, Editor editor, String key) {
            DialogTarget target = DialogTarget.capture(editor);
            if (Messages.showYesNoDialog(project,"Retire the saved example for " + key + " in this workspace?",
                    "Kairos",Messages.getQuestionIcon()) != Messages.YES || !target.unchanged(project,editor)) return;
            var args = new JsonObject();
            args.addProperty("key",key);
            project.getService(ProjectSession.class).mutate(editor,"retire",args);
        }
    }
}
