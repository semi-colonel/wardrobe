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

function ProductLinkImport({ onImported, itemId }) {
  const [link, setLink] = useState("");
  const [part, setPart] = useState("upperbody");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [savedPage, setSavedPage] = useState(null);
  const [preview, setPreview] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [unavailable, setUnavailable] = useState([]);
  const [loaded, setLoaded] = useState([]);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [clothesOnly, setClothesOnly] = useState(false);
  const savedPagePanel = useRef(null);
  const selectedPhoto = photo ?? preview?.photos.findIndex((_src, index) => loaded.includes(index) && !unavailable.includes(index));
  const canSavePhoto = Number.isInteger(selectedPhoto) && selectedPhoto >= 0 &&
    loaded.includes(selectedPhoto) && !unavailable.includes(selectedPhoto);

  useEffect(() => {
    if (!itemId) return;
    let active = true;
    setBusy(true);
    api("/api/import/product-link/preview", {
      method: "POST",
      body: JSON.stringify({ itemId }),
    }).then((result) => {
      if (active) setPreview(result);
    }).catch((error) => {
      if (active) setMessage({ text: error.message, error: true });
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [itemId]);

  function resetSelection() {
    setPreview(null);
    setPhoto(null);
    setUnavailable([]);
    setLoaded([]);
    setClothesOnly(false);
  }

  async function loadPhotos(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(null);
    resetSelection();
    try {
      if (savedPage?.size > 6 * 1024 * 1024) throw new Error("Saved HTML must be under 6 MB.");
      const html = savedPage && await savedPage.text();
      setPreview(await api("/api/import/product-link/preview", {
        method: "POST",
        body: JSON.stringify({ link, html, itemId }),
      }));
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function savePhoto() {
    if (busy || !canSavePhoto) return;
    setBusy(true);
    setMessage(null);
    try {
      const item = await api("/api/import/product-link", {
        method: "POST",
        body: JSON.stringify({ previewId: preview.id, photo: selectedPhoto, part, clothesOnly, removeBackground }),
      });
      onImported(item);
      if (itemId) return;
      resetSelection();
      setLink("");
      setSavedPage(null);
      savedPagePanel.current.open = false;
      setMessage({ text: `${item.name} is in your wardrobe.` });
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="import-product-form" onSubmit={loadPhotos}>
      {!itemId && (
        <>
          <label htmlFor="product-link">Product link</label>
          <input id="product-link" type="text" inputMode="url" autoComplete="url" maxLength={2048}
            required value={link} disabled={busy} onChange={(event) => {
              setLink(event.target.value);
              setSavedPage(null);
              resetSelection();
            }} placeholder="https://store.example/product" />
        </>
      )}
      <div className="import-product-form__actions">
        <button className="import-button import-button--primary" disabled={busy || (!itemId && !link.trim())}>
          {busy && !preview ? "Reading product…" : "Load listing photos"}
        </button>
      </div>
      <details ref={savedPagePanel}>
        <summary>Use a saved retailer page</summary>
        <p>{itemId
          ? "Save the original listing as HTML and attach it here if the store blocks the preview."
          : "For Uniqlo, Myntra, Adidas, or Westside, you can attach the saved HTML with the original product link."}</p>
        <input type="file" accept=".html,.htm,text/html" aria-label="Saved product page"
          key={link} disabled={busy} onChange={(event) => {
            setSavedPage(event.target.files[0] || null);
            resetSelection();
          }} />
      </details>
      {preview && (
        <fieldset className="product-photo-picker" disabled={busy}>
          <legend>Choose a photo for {preview.name}</legend>
          <div className="product-photo-grid">
            {preview.photos.map((src, index) => (
              <label className="product-photo-choice" key={src}>
                <input type="radio" name="listing-photo" aria-label={`Listing photo ${index + 1}`}
                  disabled={unavailable.includes(index)} checked={selectedPhoto === index}
                  onChange={() => { setPhoto(index); setClothesOnly(false); }} />
                {unavailable.includes(index) ? <span>Photo {index + 1} unavailable</span> :
                  <img src={src} alt={`Listing photo ${index + 1}`} loading={index < 6 ? "eager" : "lazy"}
                    onLoad={() => setLoaded((current) => current.includes(index) ? current : [...current, index])}
                    onError={() => setUnavailable((current) => [...current, index])} />}
              </label>
            ))}
          </div>
          <label className="clothes-only-check">
            <input type="checkbox" checked={clothesOnly} disabled={!canSavePhoto}
              onChange={(event) => { setPhoto(selectedPhoto); setClothesOnly(event.target.checked); }} />
            This photo shows only the item, with no person or model
          </label>
          <label className="clothes-only-check">
            <input type="checkbox" checked={removeBackground} onChange={(event) => setRemoveBackground(event.target.checked)} />
            Remove solid background when saving
          </label>
          <div className="import-product-form__actions">
            {!itemId && (
              <select aria-label="Wardrobe category" value={part} onChange={(event) => setPart(event.target.value)}>
                {PARTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            )}
            <button type="button" className="import-button import-button--primary"
              disabled={!canSavePhoto} onClick={savePhoto}>
              {busy ? "Saving photo…" : "Save chosen photo"}
            </button>
          </div>
        </fieldset>
      )}
      {message && <p className={message.error ? "import-status is-error" : "import-status"}
        role={message.error ? "alert" : "status"}>{message.text}</p>}
    </form>
  );
}

export function ChangeListingPhoto({ itemId, onImported, onClose }) {
  const dialog = useRef(null);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog className="import-popover" ref={dialog} aria-labelledby="change-photo-title" onClose={onClose}>
      <header className="import-popover__header">
        <h2 className="import-popover__title" id="change-photo-title">Change photo</h2>
        <button className="import-icon-button" type="button" aria-label="Close photo picker"
          onClick={() => dialog.current.close()}><X size={20} /></button>
      </header>
      <ProductLinkImport itemId={itemId} onImported={(item) => {
        onImported(item);
        dialog.current?.close();
      }} />
    </dialog>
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
