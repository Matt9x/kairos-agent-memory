package io.kairos.ide;

import java.util.HashMap;
import java.util.Map;
import java.util.prefs.AbstractPreferences;
import java.util.prefs.Preferences;
import java.util.prefs.PreferencesFactory;

/** Test JVMs must never read or modify the user's Java preferences registry. */
public final class MemoryPreferences implements PreferencesFactory {
    private final Preferences user = new Store(null,"");
    private final Preferences system = new Store(null,"");

    @Override public Preferences userRoot() { return user; }
    @Override public Preferences systemRoot() { return system; }

    private static final class Store extends AbstractPreferences {
        final Map<String,String> entries = new HashMap<>();
        final Map<String, Store> nodes = new HashMap<>();
        Store(Store parent,String name) { super(parent,name); }

        @Override protected void putSpi(String key,String value) { entries.put(key,value); }
        @Override protected String getSpi(String key) { return entries.get(key); }
        @Override protected void removeSpi(String key) { entries.remove(key); }
        @Override protected void removeNodeSpi() {
            if (parent() instanceof Store parent) parent.nodes.remove(name());
        }
        @Override protected String[] keysSpi() { return entries.keySet().toArray(String[]::new); }
        @Override protected String[] childrenNamesSpi() { return nodes.keySet().toArray(String[]::new); }
        @Override protected Store childSpi(String name) {
            return nodes.computeIfAbsent(name, s -> new Store(this,s));
        }
        @Override protected void syncSpi() {}
        @Override protected void flushSpi() {}
    }
}
