import { useEffect, useRef, useState } from "react";
import { Plus, X } from "@phosphor-icons/react";
import "./import-flow.css";

const PARTS = [
  ["upperbody", "Tops"],
  ["wholebody_up", "Jackets"],
  ["lowerbody", "Bottoms"],
  ["accessories_up", "Accessories"],
  ["shoes", "Shoes"],
];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const fileToDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error || new Error("Could not read that image."));
  reader.readAsDataURL(file);
});

async function api(path, options) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options?.headers || {}) },
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || "Could not add this item.");
  return value;
}

function ProductLinkImport({ onImported }) {
  const [link, setLink] = useState("");
  const [part, setPart] = useState("upperbody");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [savedPage, setSavedPage] = useState(null);
  const [showSavedPage, setShowSavedPage] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (savedPage?.size > 6 * 1024 * 1024) throw new Error("Saved HTML must be under 6 MB.");
      const html = savedPage && await savedPage.text();
      const item = await api("/api/import/product-link", {
        method: "POST",
        body: JSON.stringify({ link, part, html }),
      });
      onImported(item);
      setMessage({ text: `${item.name} is in your wardrobe.` });
      setLink("");
      setSavedPage(null);
      setShowSavedPage(false);
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="import-product-form" onSubmit={submit}>
      <label htmlFor="product-link">Product link</label>
      <input id="product-link" type="text" inputMode="url" autoComplete="url" maxLength={2048}
        required value={link} disabled={busy} onChange={(event) => { setLink(event.target.value); setSavedPage(null); }}
        placeholder="https://store.example/product" />
      <div className="import-product-form__actions">
        <select aria-label="Wardrobe category" value={part} disabled={busy} onChange={(event) => setPart(event.target.value)}>
          {PARTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button className="import-button import-button--primary" disabled={busy || !link.trim()}>
          {busy ? "Reading product…" : "Add product"}
        </button>
      </div>
      <details open={showSavedPage} onToggle={(event) => setShowSavedPage(event.currentTarget.open)}>
        <summary>Use saved Uniqlo, Myntra, or Adidas page</summary>
        <p>Open the product in your browser, save it as HTML, then choose the file here with the original product link above.</p>
        <input type="file" accept=".html,.htm,text/html" aria-label="Saved product page"
          key={link} disabled={busy} onChange={(event) => setSavedPage(event.target.files[0] || null)} />
      </details>
      {message && <p className={message.error ? "import-status is-error" : "import-status"}
        role={message.error ? "alert" : "status"}>{message.text}</p>}
    </form>
  );
}


export function WardrobeImportFlow({ onImported }) {
  const dialog = useRef(null);
  const [file, setFile] = useState(null);
  const [fileVersion, setFileVersion] = useState(0);
  const [name, setName] = useState("");
  const [clothesOnly, setClothesOnly] = useState(false);
  const [part, setPart] = useState("upperbody");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    function receiveImage(event) {
      const images = event.type === "paste" ? event.clipboardData?.files : event.dataTransfer?.files;
      if (event.type === "drop" && images?.length) event.preventDefault();
      const image = Array.from(images || []).find((candidate) => candidate.type.startsWith("image/"));
      if (!image || busy) return;
      event.preventDefault();
      setFile(image);
      setClothesOnly(false);
      setFileVersion((version) => version + 1);
      setMessage(null);
      if (!dialog.current.open) dialog.current.showModal();
    }
    function allowDrop(event) {
      if (Array.from(event.dataTransfer?.types || []).includes("Files")) event.preventDefault();
    }
    window.addEventListener("dragover", allowDrop);
    window.addEventListener("drop", receiveImage);
    window.addEventListener("paste", receiveImage);
    return () => {
      window.removeEventListener("dragover", allowDrop);
      window.removeEventListener("drop", receiveImage);
      window.removeEventListener("paste", receiveImage);
    };
  }, [busy]);

  async function submitPhoto(event) {
    event.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (file.size > MAX_PHOTO_BYTES) throw new Error("Photos must be 10 MB or smaller.");
      const dataUrl = await fileToDataUrl(file);
      const item = await api("/api/import/photo", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), part, clothesOnly, image: dataUrl.split(",")[1] }),
      });
      onImported(item);
      setFile(null);
      setClothesOnly(false);
      setFileVersion((version) => version + 1);
      setName("");
      setMessage({ text: `${item.name} is in your wardrobe.` });
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button className="import-tray" type="button" onClick={() => dialog.current.showModal()}>
        <Plus size={19} /> Add clothes
      </button>
      <dialog className="import-popover" ref={dialog} aria-labelledby="import-title">
        <header className="import-popover__header">
          <h2 className="import-popover__title" id="import-title">Add to your wardrobe</h2>
          <button className="import-icon-button" type="button" onClick={() => dialog.current.close()} aria-label="Close import">
            <X size={20} />
          </button>
        </header>
        <form className="import-product-form" onSubmit={submitPhoto}>
          <label htmlFor="wardrobe-photo">Clothing photo</label>
          <input id="wardrobe-photo" type="file" accept="image/*" key={fileVersion} disabled={busy}
            onChange={(event) => { setFile(event.target.files[0] || null); setClothesOnly(false); setMessage(null); }} />
          <p className="import-hint">{file ? `Selected photo: ${file.name}` : "Choose, drop, or paste a photo of one item."}</p>
          <label htmlFor="wardrobe-photo-name">Item name</label>
          <input id="wardrobe-photo-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required disabled={busy} />
          <div className="import-product-form__actions">
            <select aria-label="Photo category" value={part} onChange={(event) => setPart(event.target.value)} disabled={busy}>
              {PARTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <button className="import-button import-button--primary" disabled={!file || !name.trim() || busy}>
              {busy ? "Saving photo…" : "Add photo"}
            </button>
          </div>
          <label className="clothes-only-check">
            <input type="checkbox" checked={clothesOnly} onChange={(event) => setClothesOnly(event.target.checked)} disabled={!file || busy} />
            This photo shows only the item, with no person or model
          </label>
          {message && <p className={message.error ? "import-status is-error" : "import-status"}
            role={message.error ? "alert" : "status"}>{message.text}</p>}
        </form>
        <ProductLinkImport onImported={onImported} />
      </dialog>
    </>
  );
}
