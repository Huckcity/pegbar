/**
 * The keyboard reference, as a modal dialog.
 *
 * The table is generated from the same list the event handler dispatches from, so a shortcut
 * that works is guaranteed to be written down here.
 */

import { useEffect, useRef } from "react";
import { SHORTCUTS, type Shortcut } from "./shortcuts";

const GROUPS: { id: Shortcut["group"]; title: string }[] = [
  { id: "playback", title: "Playback" },
  { id: "sheets", title: "Sheets and history" },
  { id: "tools", title: "Tools and channels" },
  { id: "view", title: "View" },
];

export function Shortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="keys-dialog"
      aria-labelledby="keys-title"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="keys-dialog__head">
        <h2 id="keys-title">Keyboard</h2>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </header>
      <p className="keys-dialog__note">
        Every key works when the light table has focus and no field is being typed in.
      </p>
      {GROUPS.map((group) => (
        <section className="keys-dialog__group" key={group.id}>
          <h3>{group.title}</h3>
          <table>
            <tbody>
              {SHORTCUTS.filter((shortcut) => shortcut.group === group.id).map((shortcut) => (
                <tr key={shortcut.action}>
                  <th scope="row">
                    <kbd>{shortcut.cap}</kbd>
                  </th>
                  <td>{shortcut.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </dialog>
  );
}
