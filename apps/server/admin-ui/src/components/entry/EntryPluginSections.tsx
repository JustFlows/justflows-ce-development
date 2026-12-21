// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MediaImageField from "../MediaImageField";
import PluginPanelFrame from "../PluginPanelFrame";
import { usePluginMenuItems } from "../PluginMenuProvider";
import { Disclosure } from "../ui/Disclosure";
import { Tabs } from "../ui/Tabs";
import PluginContentFrame, { type PluginContentFrameHandle } from "../../pages/admin/content/PluginContentFrame";
import { contentEditorsFor, localizedLabel, shownEditors, type PluginEditorSection } from "../../config/admin-nav";
import { usePluginVisibility } from "../shell/usePluginVisibility";
import { useT } from "../../i18n/I18nProvider";
import type { EditorPanel } from "./entry-data";
import type { EntryDraft, EntryItem } from "./useEntryDraft";

/** Whether a stored checkbox value counts as ticked. */
function checked(value: unknown): boolean {
  return value === true || value === "true" || value === 1;
}

/**
 * One plugin screen embedded for this entry (for example a shop's product
 * data). It saves with the entry: its unsaved state and its save are handed
 * to the draft, and the sections it publishes become tabs.
 */
export function PluginEditor({
  draft,
  item,
  editor,
  hidden,
}: {
  draft: EntryDraft;
  item: EntryItem;
  editor: PluginEditorItem;
  /** Kept mounted while another tab shows, so its unsaved state and save stay with the entry. */
  hidden: boolean;
}) {
  const frame = useRef<PluginContentFrameHandle | null>(null);
  const [sections, setSections] = useState<PluginEditorSection[]>([]);
  /** The frame draws all its sections as collapsible rows itself. */
  const [inline, setInline] = useState(false);
  const [section, setSection] = useState<string | undefined>(undefined);
  const key = `plugin:${editor.pluginId}/${editor.id}`;
  const { registerSideSave, setSideDirty } = draft;

  useEffect(
    () =>
      registerSideSave(key, async () => {
        const result = await frame.current?.save();
        return result ?? { ok: true };
      }),
    [key, registerSideSave],
  );
  useEffect(() => () => setSideDirty(key, false), [key, setSideDirty]);
  /** Stable callbacks, so the frame does not re-subscribe on every render. */
  const onDirty = useCallback((dirty: boolean) => setSideDirty(key, dirty), [key, setSideDirty]);
  const onSections = useCallback((next: PluginEditorSection[], showsInline: boolean) => {
    setInline(showsInline);
    setSections((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, []);

  const active = inline ? undefined : section && sections.some((entry) => entry.id === section) ? section : sections[0]?.id;

  return (
    <div className="jf-entry__plugin" hidden={hidden}>
      {!inline && sections.length > 1 && (
        <Tabs
          label={editor.label}
          value={active ?? ""}
          onChange={setSection}
          items={sections.map((entry) => ({ value: entry.id, label: entry.label }))}
        />
      )}
      <PluginContentFrame
        ref={frame}
        item={editor}
        contentId={item.id}
        translationGroupId={item.translationGroupId ?? item.id}
        hidden={hidden}
        sectionId={active}
        onDirty={onDirty}
        onSections={onSections}
      />
    </div>
  );
}

export type PluginEditorItem = ReturnType<typeof contentEditorsFor>[number];

/**
 * Plugin screens that edit this content type (a shop's product data, say), in menu order.
 * A screen whose menu item has a `visibility` route shows only once that route answers
 * `{ visible: true }`, as in the sidebar.
 */
export function usePluginEditors(type: string): PluginEditorItem[] {
  const menuItems = usePluginMenuItems();
  const editors = useMemo(() => contentEditorsFor(menuItems, type), [menuItems, type]);
  const visible = usePluginVisibility(useMemo(() => editors.flatMap((item) => item.visibilityUrl ?? []), [editors]));
  return useMemo(() => shownEditors(editors, visible), [editors, visible]);
}

/**
 * Editor panels active plugins declare: fields saved in the entry's fields,
 * or an app frame. (Whole plugin screens get their own tab; see `PluginEditor`.)
 */
export function EntryEditorPanels({
  item,
  panels,
  publicHref,
  patchField,
}: {
  item: EntryItem;
  panels: EditorPanel[];
  publicHref: string;
  patchField: (key: string, value: unknown) => void;
}) {
  const { locale } = useT();

  return (
    <>
      {panels.map((panel) => {
        const title = localizedLabel(panel.title, locale);
        return (
          <Disclosure key={`${panel.pluginId}:${panel.id}`} title={title}>
            <div className="jf-entry__stack">
              {panel.app ? (
                <PluginPanelFrame pluginId={panel.pluginId} app={panel.app} target={{ contentId: item.id }} catalogs={panel.catalogs} title={title} />
              ) : (
                (panel.fields ?? []).map((field) => {
                  const id = `jf-panel-${panel.pluginId.replace(/\./g, "-")}-${field.key}`;
                  const label = localizedLabel(field.label, locale);
                  const hint = localizedLabel(field.hint, locale);
                  const placeholder = localizedLabel(field.placeholder, locale)
                    .replaceAll("{title}", item.title)
                    .replaceAll("{excerpt}", item.excerpt ?? "")
                    .replaceAll("{url}", publicHref);
                  const value = item.fields?.[field.key];
                  if (field.type === "image") {
                    return (
                      <MediaImageField
                        key={field.key}
                        id={id}
                        label={label}
                        description={hint}
                        value={typeof value === "string" ? value : ""}
                        onChange={(url) => patchField(field.key, url)}
                      />
                    );
                  }
                  if (field.type === "checkbox") {
                    return (
                      <div className="jf-field" key={field.key}>
                        <label className="jf-row" style={{ gap: "0.5rem" }} htmlFor={id}>
                          <input id={id} type="checkbox" checked={checked(value)} onChange={(e) => patchField(field.key, e.target.checked)} />
                          {label}
                        </label>
                        {hint && <span className="jf-field__hint">{hint}</span>}
                      </div>
                    );
                  }
                  return (
                    <div className="jf-field" key={field.key}>
                      <label className="jf-field__label" htmlFor={id}>
                        {label}
                      </label>
                      {field.type === "textarea" ? (
                        <textarea
                          id={id}
                          className="jf-input"
                          rows={4}
                          value={typeof value === "string" ? value : ""}
                          onChange={(e) => patchField(field.key, e.target.value)}
                          placeholder={placeholder}
                        />
                      ) : (
                        <input
                          id={id}
                          className="jf-input"
                          type={field.type === "url" ? "url" : "text"}
                          value={typeof value === "string" ? value : ""}
                          onChange={(e) => patchField(field.key, e.target.value)}
                          placeholder={placeholder}
                        />
                      )}
                      {hint && <span className="jf-field__hint">{hint}</span>}
                    </div>
                  );
                })
              )}
            </div>
          </Disclosure>
        );
      })}
    </>
  );
}
