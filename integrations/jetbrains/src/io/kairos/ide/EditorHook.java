package io.kairos.ide;

import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.event.EditorFactoryEvent;
import com.intellij.openapi.editor.event.EditorFactoryListener;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.FileEditorManagerEvent;
import com.intellij.openapi.fileEditor.FileEditorManagerListener;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import java.nio.file.Files;

/** Declarative listeners are installed by the plugin descriptor, including in restored windows. */
public final class EditorHook implements EditorFactoryListener, FileEditorManagerListener {
    @Override public void editorCreated(EditorFactoryEvent event) { update(event.getEditor().getProject()); }
    @Override public void editorReleased(EditorFactoryEvent event) {
        Project p = event.getEditor().getProject();
        if (p != null && !p.isDisposed()) {
            var session = p.getServiceIfCreated(ProjectSession.class);
            if (session != null) session.released(event.getEditor());
        }
    }
    @Override public void fileOpened(FileEditorManager manager, VirtualFile file) { update(manager.getProject()); }
    @Override public void fileClosed(FileEditorManager manager, VirtualFile file) { update(manager.getProject()); }
    @Override public void selectionChanged(FileEditorManagerEvent event) { update(event.getManager().getProject()); }

    static void update(Project project) {
        if (project == null || project.isDisposed() || project.isDefault()) return;
        ProjectSession session = project.getServiceIfCreated(ProjectSession.class);
        if (session == null && Files.isRegularFile(Settings.profile())) session = project.getService(ProjectSession.class);
        if (session != null) session.refresh();
    }
}
