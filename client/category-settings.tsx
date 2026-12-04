// K1: the "Categories" group of the settings page (its title comes from the group, H3). Add,
// rename and delete categories and edit their folder rules. Every change is saved on the server
// straight away, like the other settings.
// K5: below the list, the project-folder categories (one per project folder with sessions): rename
// or switch off; only those changes are stored.
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgents, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { CATEGORY_NAME_MAX, GENERAL_ID, type Categories, type Category } from "../shared/categories";
import {
  addCategory,
  addRule,
  deleteCategory,
  folderCandidate,
  folderItems,
  removeRule,
  renameCategory,
  renameFolderCategory,
  resetFolderCategory,
  switchFolderCategory,
  type Edit,
  type FolderEdit,
  type FolderItem,
} from "./category-edit";
import { inCockpit } from "./model";
import { Toggle } from "./controls";

type Theme = PluginSidebarViewProps["theme"];

export function CategorySettings({
  theme,
  categories,
  onChange,
}: {
  theme: Theme;
  categories: Categories;
  onChange: (next: Categories) => void;
}) {
  const colors = theme.colors;
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = categories.list;
  // Saves a good edit; answers its error otherwise (null when saved).
  const apply = (edit: Edit): string | null => {
    if (!edit.ok) return edit.error;
    onChange({ ...categories, list: edit.list });
    return null;
  };
  const add = () => {
    const problem = apply(addCategory(list, name));
    setError(problem);
    if (!problem) setName("");
  };
  return (
    <View>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 14 }}>
        Each session gets one category: your own pick on the row first, then the folders listed here, then
        its project folder (below), then Claude Haiku's pick from the session name (new sessions only),
        else General. Folders on the server are relative to the root folder (e.g. clients/client-a) or full
        paths; folders on the second computer are full paths.
      </Text>
      <View style={{ gap: 10, marginTop: 10 }}>
        {list.map((category) => (
          <CategoryItem
            key={category.id}
            theme={theme}
            category={category}
            onRename={(raw) => apply(renameCategory(list, category.id, raw))}
            onDelete={() => void apply(deleteCategory(list, category.id))}
            onAddRule={(raw) => apply(addRule(list, category.id, raw))}
            onRemoveRule={(rule) => void apply(removeRule(list, category.id, rule))}
          />
        ))}
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 12, marginBottom: 4 }}>New category</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        <TextInput
          value={name}
          onChangeText={(next) => {
            setName(next);
            setError(null);
          }}
          placeholder="Name, e.g. Freelance"
          placeholderTextColor={colors.foregroundMuted}
          maxLength={CATEGORY_NAME_MAX}
          accessibilityLabel="Name of the new category"
          onSubmitEditing={add}
          style={{ ...inputStyle(theme), width: 180 }}
        />
        <SmallButton theme={theme} label="Add" onPress={add} />
      </View>
      {error ? <Text style={{ color: colors.statusDanger, fontSize: 11, marginTop: 4 }}>{error}</Text> : null}
      <FolderCategories theme={theme} categories={categories} onChange={onChange} />
    </View>
  );
}

// K5: one line per project folder: its name (renamable), on/off, and how many sessions run there.
function FolderCategories({
  theme,
  categories,
  onChange,
}: {
  theme: Theme;
  categories: Categories;
  onChange: (next: Categories) => void;
}) {
  const colors = theme.colors;
  const list = categories.list;
  const folders = categories.folders;
  const groups = useAgents({
    where: (agent) => inCockpit(agent),
    groupBy: (agent) => folderCandidate(agent.cwd, list) ?? "-",
  });
  const counts = new Map<string, number>();
  for (const group of groups) if (group.key !== "-") counts.set(String(group.key), group.items.length);
  const items = folderItems(list, folders, counts);
  const apply = (edit: FolderEdit): string | null => {
    if (!edit.ok) return edit.error;
    onChange({ ...categories, folders: edit.folders });
    return null;
  };
  return (
    <View>
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "700", marginTop: 18 }}>Project folders</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 6 }}>
        Every project folder is a category by itself, named after the folder: on the server the folders in
        the root folder (inside clients/ and projects/ one level down), on the second computer the folders
        in ~/projects. Folders listed above win. Switched off, its sessions go to Haiku's pick or General.
      </Text>
      {items.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, marginTop: 8 }}>No sessions in a project folder right now.</Text>
      ) : null}
      <View style={{ gap: 6, marginTop: 8 }}>
        {items.map((item) => (
          <FolderLine
            key={item.id}
            theme={theme}
            item={item}
            onRename={(raw) =>
              apply(
                renameFolderCategory(
                  folders,
                  item.id,
                  raw,
                  items.filter((other) => other.id !== item.id).map((other) => other.name),
                ),
              )
            }
            onSwitch={(on) => void apply({ ok: true, folders: switchFolderCategory(folders, item.id, on) })}
            onReset={() => void apply({ ok: true, folders: resetFolderCategory(folders, item.id) })}
          />
        ))}
      </View>
    </View>
  );
}

function FolderLine({
  theme,
  item,
  onRename,
  onSwitch,
  onReset,
}: {
  theme: Theme;
  item: FolderItem;
  onRename: (raw: string) => string | null;
  onSwitch: (on: boolean) => void;
  onReset: () => void;
}) {
  const colors = theme.colors;
  const [draft, setDraft] = useState(item.name);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(item.name), [item.name]);
  const rename = () => {
    if (draft.trim() === item.name) return setError(null);
    const problem = onRename(draft);
    setError(problem);
    if (problem) setDraft(item.name);
  };
  const note =
    (item.count === 1 ? "1 session" : item.count + " sessions") +
    (item.name !== item.folderName ? " \u00b7 folder name " + item.folderName : "") +
    (item.joins && !item.off ? " \u00b7 goes to " + item.joins : "");
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, padding: 8, gap: 4, opacity: item.off ? 0.6 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TextInput
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            setError(null);
          }}
          onSubmitEditing={rename}
          onBlur={rename}
          maxLength={CATEGORY_NAME_MAX}
          accessibilityLabel={"Name of the folder category " + item.name}
          style={{ ...inputStyle(theme), flex: 1, minWidth: 0, fontWeight: "600" }}
        />
        {item.changed ? <SmallButton theme={theme} label="Reset" onPress={onReset} /> : null}
      </View>
      <Toggle theme={theme} label={item.off ? "Off" : "On"} value={!item.off} onChange={onSwitch} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{note}</Text>
      {error ? <Text style={{ color: colors.statusDanger, fontSize: 11 }}>{error}</Text> : null}
    </View>
  );
}

function CategoryItem({
  theme,
  category,
  onRename,
  onDelete,
  onAddRule,
  onRemoveRule,
}: {
  theme: Theme;
  category: Category;
  onRename: (raw: string) => string | null;
  onDelete: () => void;
  onAddRule: (raw: string) => string | null;
  onRemoveRule: (rule: string) => void;
}) {
  const colors = theme.colors;
  const general = category.id === GENERAL_ID;
  const [draft, setDraft] = useState(category.name);
  const [rule, setRule] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setDraft(category.name), [category.name]);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);
  const rename = () => {
    if (draft.trim() === category.name) return setError(null);
    const problem = onRename(draft);
    setError(problem);
    if (problem) setDraft(category.name);
  };
  const addFolder = () => {
    const problem = onAddRule(rule);
    setError(problem);
    if (!problem) setRule("");
  };
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 6, padding: 8, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TextInput
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            setError(null);
          }}
          onSubmitEditing={rename}
          onBlur={rename}
          maxLength={CATEGORY_NAME_MAX}
          accessibilityLabel={"Name of the category " + category.name}
          style={{ ...inputStyle(theme), flex: 1, minWidth: 0, fontWeight: "600" }}
        />
        {general ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>fallback</Text>
        ) : (
          <SmallButton
            theme={theme}
            label={confirming ? "Really delete?" : "Delete"}
            danger={confirming}
            onPress={() => {
              if (!confirming) return setConfirming(true);
              setConfirming(false);
              onDelete();
            }}
          />
        )}
      </View>
      {general ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>Every session no other category takes.</Text>
      ) : (
        <>
          {category.rules.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>No folders: only your own picks and Haiku's.</Text>
          ) : null}
          {category.rules.map((item) => (
            <View key={item} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 12 }}>
                {item}
              </Text>
              <SmallButton theme={theme} label="Remove" onPress={() => onRemoveRule(item)} />
            </View>
          ))}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <TextInput
              value={rule}
              onChangeText={(next) => {
                setRule(next);
                setError(null);
              }}
              placeholder="Folder, e.g. clients/client-a"
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={"New folder for " + category.name}
              onSubmitEditing={addFolder}
              style={{ ...inputStyle(theme), flexGrow: 1, minWidth: 180 }}
            />
            <SmallButton theme={theme} label="Add folder" onPress={addFolder} />
          </View>
        </>
      )}
      {error ? <Text style={{ color: colors.statusDanger, fontSize: 11 }}>{error}</Text> : null}
    </View>
  );
}

function inputStyle(theme: Theme) {
  const colors = theme.colors;
  return {
    color: colors.foreground,
    fontSize: 12,
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderRadius: 4,
    borderColor: colors.border,
    backgroundColor: colors.surface0,
  };
}

function SmallButton({ theme, label, onPress, danger = false }: { theme: Theme; label: string; onPress: () => void; danger?: boolean }) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger ? colors.statusDanger : colors.border,
      }}
    >
      <Text style={{ color: danger ? colors.statusDanger : colors.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
