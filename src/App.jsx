import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CoatHanger, ImageSquare, List, Plus, Shuffle, TShirt, Trash, User, X } from "@phosphor-icons/react";
import { ChangeListingPhoto, WardrobeImportFlow } from "./import-flow.jsx";
import { OptimizedImage } from "./OptimizedImage.jsx";

const STORAGE_KEY = "open-wardrobe-edits-v1";
const DELETED_STORAGE_KEY = "open-wardrobe-deleted-v1";

const TYPES = [
  { id: "all", label: "All" },
  { id: "upperbody", label: "Tops", singular: "Top" },
  { id: "wholebody_up", label: "Jackets", singular: "Jacket" },
  { id: "lowerbody", label: "Bottoms", singular: "Bottom" },
  { id: "accessories_up", label: "Accessories", singular: "Accessory" },
  { id: "shoes", label: "Shoes", singular: "Shoes" },
];

const TYPE_MAP = Object.fromEntries(TYPES.map((type) => [type.id, type]));
const ROW_TYPES = ["upperbody", "lowerbody", "shoes", "wholebody_up", "accessories_up"].map((id) => TYPE_MAP[id]);
const OTHER_TYPE = { id: "other", label: "Other items" };


function readEdits() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}


function persistEdit(item) {
  const edits = readEdits();
  edits[item.id] = {
    name: item.name || "",
    part: item.part,
    color: item.color || null,
    secondaryColor: item.secondaryColor || null,
    tags: item.tags || [],
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(edits));
}

function removePersistedEdit(id) {
  const edits = readEdits();
  delete edits[id];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(edits));
}

function readDeletedItems() {
  try {
    const value = JSON.parse(localStorage.getItem(DELETED_STORAGE_KEY) || "[]");
    return new Set(Array.isArray(value) ? value : []);
  } catch {
    return new Set();
  }
}

function persistDeletedItem(id) {
  const deleted = readDeletedItems();
  deleted.add(id);
  localStorage.setItem(DELETED_STORAGE_KEY, JSON.stringify([...deleted]));
}

function rgbToHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0")).join("")}`;
}

function colorDistance(first, second) {
  return Math.sqrt(
    ((first.red - second.red) ** 2)
    + ((first.green - second.green) ** 2)
    + ((first.blue - second.blue) ** 2),
  );
}

function extractPalette(image) {
  const canvas = document.createElement("canvas");
  canvas.width = 72;
  canvas.height = 72;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const buckets = new Map();

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha < 72) continue;

    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    const key = `${Math.round(red / 28)}-${Math.round(green / 28)}-${Math.round(blue / 28)}`;
    const current = buckets.get(key) || { red: 0, green: 0, blue: 0, count: 0 };
    current.red += red;
    current.green += green;
    current.blue += blue;
    current.count += 1;
    buckets.set(key, current);
  }

  const ranked = [...buckets.values()]
    .map((bucket) => ({
      red: Math.round(bucket.red / bucket.count),
      green: Math.round(bucket.green / bucket.count),
      blue: Math.round(bucket.blue / bucket.count),
      count: bucket.count,
    }))
    .sort((a, b) => b.count - a.count);

  const selected = [];
  for (const color of ranked) {
    if (selected.every((existing) => colorDistance(existing, color) > 38)) selected.push(color);
    if (selected.length === 5) break;
  }

  return selected.map((color) => rgbToHex(color.red, color.green, color.blue));
}

function buildSamplingCanvas(image) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0);
  return canvas;
}

function sampleImageColor(image, canvas, event) {
  const bounds = image.getBoundingClientRect();
  const scale = Math.min(bounds.width / image.naturalWidth, bounds.height / image.naturalHeight);
  const renderedWidth = image.naturalWidth * scale;
  const renderedHeight = image.naturalHeight * scale;
  const offsetX = (bounds.width - renderedWidth) / 2;
  const offsetY = (bounds.height - renderedHeight) / 2;
  const imageX = Math.floor((event.clientX - bounds.left - offsetX) / scale);
  const imageY = Math.floor((event.clientY - bounds.top - offsetY) / scale);

  if (imageX < 0 || imageY < 0 || imageX >= canvas.width || imageY >= canvas.height) return null;

  const context = canvas.getContext("2d", { willReadFrequently: true });
  for (let radius = 0; radius <= 18; radius += 2) {
    const startX = Math.max(0, imageX - radius);
    const startY = Math.max(0, imageY - radius);
    const width = Math.min(canvas.width - startX, (radius * 2) + 1);
    const height = Math.min(canvas.height - startY, (radius * 2) + 1);
    const data = context.getImageData(startX, startY, width, height).data;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] > 96) return rgbToHex(data[index], data[index + 1], data[index + 2]);
    }
  }

  return null;
}

function GalleryItem({ item, selected, onOpen, inRow = false }) {
  const type = TYPE_MAP[item.part]?.singular || "wardrobe item";

  return (
    <button
      className={`gallery-item${selected ? " selected" : ""}`}
      type="button"
      onClick={() => onOpen(item.id)}
      aria-label={`View ${item.name || type}`}
      aria-pressed={selected}
      data-testid={`wardrobe-item-${item.id}`}
    >
      <OptimizedImage
        src={item.thumbnail || item.image}
        alt=""
        sizes={inRow ? "(max-width: 520px) 140px, 220px" : "(max-width: 520px) calc(50vw - 16px), (max-width: 860px) calc(33vw - 18px), 180px"}
        breakpoints={[120, 180, 240, 320, 480]}
      />
    </button>
  );
}

function TagEditor({ tags, onChange }) {
  const [input, setInput] = useState("");

  const addTag = () => {
    const nextTag = input.trim().replace(/^#/, "");
    if (!nextTag || tags.some((tag) => tag.toLowerCase() === nextTag.toLowerCase())) return;
    onChange([...tags, nextTag]);
    setInput("");
  };

  return (
    <div className="tag-editor">
      <div className="editable-tags">
        {tags.map((tag) => (
          <span className="editable-tag" key={tag}>
            {tag}
            <button type="button" onClick={() => onChange(tags.filter((existing) => existing !== tag))} aria-label={`Remove ${tag}`}>
              <X size={12} weight="regular" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      <div className="tag-input-row">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              addTag();
            }
          }}
          placeholder="Add a detail"
          aria-label="Add detail tag"
        />
        <button type="button" onClick={addTag} disabled={!input.trim()} aria-label="Add detail">
          <Plus size={15} weight="regular" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ColorControl({ label, field, value, palette, onChange, sampling, setSampling, optional = false, onClear, onAdd }) {
  if (optional && !value) {
    return (
      <div className="color-slot empty-color-slot">
        <div className="color-slot-heading">
          <span>{label}</span>
          <small>Optional</small>
        </div>
        <p>No distinct secondary color detected.</p>
        <button className="add-secondary-button" type="button" onClick={onAdd}>Add secondary color</button>
      </div>
    );
  }

  return (
    <div className="color-slot">
      <div className="color-slot-heading">
        <span>{label}</span>
        {optional && <button type="button" onClick={onClear}>Remove</button>}
      </div>
      <label className="selected-color-control">
        <input
          type="color"
          value={value || "#9a9286"}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`Choose ${label.toLowerCase()}`}
        />
        <span className="selected-color-copy">
          <small>Selected</small>
          <strong>{value || "Custom"}</strong>
        </span>
      </label>
      <div className="suggestion-heading">
        <span>Image suggestions</span>
        <small>Click to apply</small>
      </div>
      <div className="palette" aria-label={`${label} suggestions from image`}>
        {palette.map((color) => (
          <button
            type="button"
            key={color}
            className={value?.toLowerCase() === color.toLowerCase() ? "active" : ""}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
            aria-label={`Use ${color} as ${label.toLowerCase()}`}
            title={color}
          />
        ))}
      </div>
      <button
        className={`sample-button${sampling === field ? " active" : ""}`}
        type="button"
        onClick={() => setSampling((current) => current === field ? null : field)}
      >
        {sampling === field ? "Cancel picking" : `Pick ${label.toLowerCase()} from image`}
      </button>
    </div>
  );
}

function ItemEditor({ draft, setDraft, palette, sampling, setSampling, sampleStatus }) {
  const suggestedSecondary = palette.find((color) => color.toLowerCase() !== draft.color?.toLowerCase()) || "#9a9286";

  return (
    <div className="item-editor">
      <label className="field">
        <span>Name</span>
        <input
          value={draft.name}
          onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
          placeholder={TYPE_MAP[draft.part]?.singular || "Wardrobe item"}
        />
      </label>

      <label className="field">
        <span>Category</span>
        <select value={draft.part} onChange={(event) => setDraft((current) => ({ ...current, part: event.target.value }))}>
          {TYPES.slice(1).map((type) => <option value={type.id} key={type.id}>{type.label}</option>)}
        </select>
      </label>

      <fieldset className="color-field">
        <legend>Colors</legend>
        <div className="colors-editor">
          <ColorControl
            label="Primary color"
            field="primary"
            value={draft.color}
            palette={palette}
            onChange={(color) => setDraft((current) => ({ ...current, color }))}
            sampling={sampling}
            setSampling={setSampling}
          />
          <ColorControl
            label="Secondary color"
            field="secondary"
            value={draft.secondaryColor}
            palette={palette}
            onChange={(secondaryColor) => setDraft((current) => ({ ...current, secondaryColor }))}
            sampling={sampling}
            setSampling={setSampling}
            optional
            onClear={() => setDraft((current) => ({ ...current, secondaryColor: null }))}
            onAdd={() => setDraft((current) => ({ ...current, secondaryColor: suggestedSecondary }))}
          />
        </div>
        <p className="color-help" aria-live="polite">{sampling ? `Click anywhere on the garment to sample the ${sampling} color.` : sampleStatus || "Primary colors come from the image. A secondary is suggested only when a distinct color has meaningful coverage."}</p>
      </fieldset>

      <div className="field details-field">
        <span>Details</span>
        <TagEditor tags={draft.tags} onChange={(tags) => setDraft((current) => ({ ...current, tags }))} />
      </div>
    </div>
  );
}

function ItemViewer({ item, onClose, onSave, onDelete, onClothesOnlyChange, onPhotoChange }) {
  const closeButtonRef = useRef(null);
  const imageRef = useRef(null);
  const samplingCanvasRef = useRef(null);
  const shakeTimerRef = useRef(null);
  const [sampling, setSampling] = useState(null);
  const [sampleStatus, setSampleStatus] = useState("");
  const [palette, setPalette] = useState(item.palette || []);
  const [draft, setDraft] = useState({ name: item.name || "", part: item.part, color: item.color || "#9a9286", secondaryColor: item.secondaryColor || null, tags: [...(item.tags || [])] });
  const [shaking, setShaking] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");

  async function confirmPhoto(clothesOnly) {
    setPhotoBusy(true);
    setPhotoError("");
    try {
      const response = await fetch(`/api/import/wardrobe/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clothesOnly }),
      });
      if (!response.ok) throw new Error("Could not save the photo setting.");
      onClothesOnlyChange(item.id, (await response.json()).clothesOnly);
    } catch (error) {
      setPhotoError(error.message);
    } finally {
      setPhotoBusy(false);
    }
  }

  const [closeBlocked, setCloseBlocked] = useState(false);
  const type = TYPE_MAP[item.part]?.singular || "Wardrobe item";
  const hasModeledImage = Boolean(item.modeledImage);
  const pieceRotation = useMemo(() => {
    const hash = [...item.id].reduce((total, character) => total + character.charCodeAt(0), 0);
    return `${(hash % 9) - 4}deg`;
  }, [item.id]);

  const isDirty = useMemo(() => {
    const normalizedTags = (tags) => tags.map((tag) => tag.trim()).filter(Boolean);
    return JSON.stringify({
      name: draft.name.trim(),
      part: draft.part,
      color: draft.color?.toLowerCase() || null,
      secondaryColor: draft.secondaryColor?.toLowerCase() || null,
      tags: normalizedTags(draft.tags),
    }) !== JSON.stringify({
      name: (item.name || "").trim(),
      part: item.part,
      color: item.color?.toLowerCase() || null,
      secondaryColor: item.secondaryColor?.toLowerCase() || null,
      tags: normalizedTags(item.tags || []),
    });
  }, [draft, item]);

  const nudgeUnsaved = useCallback(() => {
    setCloseBlocked(true);
    setShaking(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setShaking(true));
    });
    clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = setTimeout(() => setShaking(false), 420);
  }, []);

  const requestClose = useCallback(() => {
    if (isDirty) nudgeUnsaved();
    else onClose();
  }, [isDirty, nudgeUnsaved, onClose]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        if (sampling) setSampling(null);
        else requestClose();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    document.body.classList.add("viewer-open");
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.classList.remove("viewer-open");
      clearTimeout(shakeTimerRef.current);
    };
  }, [requestClose, sampling]);

  useEffect(() => {
    if (!isDirty) setCloseBlocked(false);
  }, [isDirty]);

  useEffect(() => {
    setSampling(null);
    setSampleStatus("");
    setPalette(item.palette || []);
    setDraft({ name: item.name || "", part: item.part, color: item.color || "#9a9286", secondaryColor: item.secondaryColor || null, tags: [...(item.tags || [])] });
  }, [item]);

  const cancelEditing = () => {
    setDraft({ name: item.name || "", part: item.part, color: item.color || "#9a9286", secondaryColor: item.secondaryColor || null, tags: [...(item.tags || [])] });
    setSampling(null);
    setSampleStatus("");
    onClose();
  };

  const saveEditing = () => {
    onSave({ ...item, ...draft, name: draft.name.trim(), tags: draft.tags.map((tag) => tag.trim()).filter(Boolean) });
    setSampling(null);
    setSampleStatus("Changes saved.");
  };

  const handleImageLoad = (event) => {
    samplingCanvasRef.current = buildSamplingCanvas(event.currentTarget);
    const extracted = extractPalette(event.currentTarget);
    setPalette([...new Set([...(item.palette || []), ...extracted])].slice(0, 5));
  };

  const handleImageClick = (event) => {
    if (!sampling || !samplingCanvasRef.current) return;
    const color = sampleImageColor(event.currentTarget, samplingCanvasRef.current, event);
    if (!color) {
      setSampleStatus("That spot is transparent—try directly on the garment.");
      return;
    }
    const targetField = sampling === "secondary" ? "secondaryColor" : "color";
    setDraft((current) => ({ ...current, [targetField]: color }));
    setPalette((current) => [color, ...current.filter((existing) => existing.toLowerCase() !== color.toLowerCase())].slice(0, 5));
    setSampleStatus(`Sampled ${color} as the ${sampling} color.`);
    setSampling(null);
  };

  const garmentArtwork = (
    <div
      className={`viewer-art${hasModeledImage ? " viewer-art-floating" : ""}${sampling ? " sampling" : ""}`}
      style={hasModeledImage ? { "--piece-rotation": pieceRotation } : undefined}
    >
      <OptimizedImage
        ref={imageRef}
        src={item.image}
        alt={`Selected ${type.toLowerCase()}`}
        sizes="(max-width: 520px) 40vw, 300px"
        breakpoints={[160, 240, 320, 480, 640]}
        priority
        onLoad={handleImageLoad}
        onClick={handleImageClick}
      />
      {sampling && <span className="sample-hint">Click garment to sample</span>}
    </div>
  );

  return (
    <div className="viewer-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && requestClose()}>
    <div className="viewer-entry">
    <aside className={`viewer editing${hasModeledImage ? " has-modeled-image" : ""}${shaking ? " shake" : ""}`} role="dialog" aria-modal="true" aria-label="Selected wardrobe item">
      <button className="viewer-icon-close" type="button" onClick={requestClose} aria-label="Close viewer" ref={closeButtonRef}>
        <X size={24} weight="light" aria-hidden="true" />
      </button>

      {hasModeledImage ? (
        <div className="modeled-hero">
          <OptimizedImage
            className="modeled-hero-photo"
            src={item.modeledImage}
            alt={`${draft.name || type} worn by a model`}
            sizes="(max-width: 860px) 100vw, 520px"
            breakpoints={[320, 480, 640, 800, 1040, 1280]}
            quality={82}
            priority
          />
          <div className="viewer-heading modeled-heading">
            <div>
              <h2>{draft.name || TYPE_MAP[draft.part]?.singular}</h2>
            </div>
          </div>
          {garmentArtwork}
        </div>
      ) : (
        <>
          <div className="viewer-heading">
            <div>
              <h2>{draft.name || TYPE_MAP[draft.part]?.singular}</h2>
            </div>
          </div>
          {garmentArtwork}
        </>
      )}

      <div className="viewer-details editing">
        <ItemEditor
          draft={draft}
          setDraft={setDraft}
          palette={palette}
          sampling={sampling}
          setSampling={setSampling}
          sampleStatus={sampleStatus}
        />

        <label className="clothes-only-check">
          <input type="checkbox" checked={item.clothesOnly === true} disabled={photoBusy}
            onChange={(event) => confirmPhoto(event.target.checked)} />
          The item photo shows only the clothing, with no person or model
        </label>
        {photoError && <p role="alert" className="import-status is-error">{photoError}</p>}

        {item.product && (
          <section className="viewer-product" aria-label="Product details">
            <p>{item.product.description}</p>
            <dl>
              {[
                ["Brand", item.product.brand],
                ["Price", [item.product.price, item.product.currency].filter(Boolean).join(" ")],
                ["Availability", item.product.availability?.replace(/([a-z])([A-Z])/g, "$1 $2")],
                ["Store category", item.product.category],
                ["SKU", item.product.sku],
              ].filter(([, value]) => value).map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <div className="viewer-product-actions">
              {item.product.sourceUrl && (
                <>
                  <button className="secondary-button" type="button" onClick={() => setPhotoPickerOpen(true)}>
                    <ImageSquare size={17} aria-hidden="true" /> Change photo
                  </button>
                  <a href={item.product.sourceUrl} target="_blank" rel="noreferrer">View source product</a>
                </>
              )}
            </div>
          </section>
        )}

        {closeBlocked && <p className="unsaved-notice" role="status">Save or cancel changes before closing.</p>}

        <div className="viewer-actions">
          <button className="delete-button" type="button" onClick={() => onDelete(item.id)}>
            <Trash size={15} weight="regular" aria-hidden="true" /> Delete
          </button>
          <span className="action-spacer" />
          <button className="secondary-button" type="button" onClick={cancelEditing}>Cancel</button>
          <button className="primary-button" type="button" onClick={saveEditing}>
            <Check size={15} weight="bold" aria-hidden="true" /> Save
          </button>
        </div>
      </div>
    {photoPickerOpen && <ChangeListingPhoto itemId={item.id} onImported={onPhotoChange}
      onClose={() => setPhotoPickerOpen(false)} />}
    </aside>
    </div>
    </div>
  );
}

const FIT_TYPES = ROW_TYPES.slice(0, 3);

function randomFit(itemsByType, previous = {}) {
  return Object.fromEntries(FIT_TYPES.map(({ id }) => {
    const pieces = itemsByType.get(id) || [];
    const choices = pieces.length > 1 ? pieces.filter((item) => item.id !== previous[id]) : pieces;
    return [id, choices[Math.floor(Math.random() * choices.length)]?.id];
  }));
}

function FitViewer({ itemsByType: wardrobeItems, onOpen }) {
  const itemsByType = useMemo(() => new Map(FIT_TYPES.map(({ id }) => [
    id, (wardrobeItems.get(id) || []).filter((item) => item.clothesOnly === true && item.image),
  ])), [wardrobeItems]);
  const [fit, setFit] = useState(() => randomFit(itemsByType));
  const canShuffle = FIT_TYPES.some(({ id }) => (itemsByType.get(id)?.length || 0) > 1);

  return (
    <section className="fit-viewer" aria-labelledby="fit-title">
      <header className="fit-header">
        <h2 id="fit-title">Fit Viewer</h2>
        <button type="button" onClick={() => setFit((previous) => randomFit(itemsByType, previous))} disabled={!canShuffle}>
          <Shuffle aria-hidden="true" size={18} /> Shuffle fit
        </button>
      </header>
      <div className="fit-stack" aria-live="polite">
        {FIT_TYPES.map(({ id, label }) => {
          const pieces = itemsByType.get(id) || [];
          const item = pieces.find(({ id: itemId }) => itemId === fit[id]) || pieces[0];
          return (
            <section className={`fit-slot${item ? " has-piece" : ""}`} key={id} aria-label={label}>
              {item ? (
                <button className="fit-piece" type="button" aria-label={`View ${item.name || label}`} onClick={() => onOpen(item.id)}>
                  <OptimizedImage src={item.image || item.thumbnail} alt="" sizes="300px" breakpoints={[180, 320, 480, 640]} />
                </button>
              ) : <div className="fit-slot-empty"><h3>{label}</h3><p>Confirm a clothes-only photo in Wardrobe to fill this slot.</p></div>}
            </section>
          );
        })}
      </div>
    </section>
  );
}

export function App() {
  const [items, setItems] = useState([]);
  const [activeType, setActiveType] = useState("all");
  const [view, setView] = useState("wardrobe");
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/import/wardrobe", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Could not load the wardrobe.");
        return response.json();
      })
      .then((loadedItems) => {
        const edits = readEdits();
        const deleted = readDeletedItems();
        const visibleItems = loadedItems.filter((item) => !deleted.has(item.id));
        setItems(visibleItems.map((item) => ({ ...item, ...(edits[item.id] || {}) })));
      })
      .catch((requestError) => setError(requestError.message))
      .finally(() => setLoading(false));
  }, []);

  const selectedItem = items.find((item) => item.id === selectedId) || null;

  const itemsByType = useMemo(() => {
    const groups = new Map();
    for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
      const type = ROW_TYPES.find(({ id }) => id === item.part) || OTHER_TYPE;
      if (!groups.has(type.id)) groups.set(type.id, []);
      groups.get(type.id).push(item);
    }
    return groups;
  }, [items]);

  const galleryItem = (item, inRow = false) => (
    <GalleryItem key={item.id} item={item} selected={selectedId === item.id} onOpen={setSelectedId} inRow={inRow} />
  );

  const chooseType = (typeId) => {
    setActiveType(typeId);
    setSelectedId(null);
  };

  const saveItem = (updatedItem) => {
    setItems((current) => current.map((item) => item.id === updatedItem.id ? updatedItem : item));
    persistEdit(updatedItem);
  };

  const deleteItem = async (id) => {
    if (id.startsWith("import-")) {
      try {
        const response = await fetch(`/api/import/wardrobe/${id}`, { method: "DELETE" });
        if (!response.ok && response.status !== 404) throw new Error("Could not delete the imported item.");
      } catch (requestError) {
        setError(requestError.message);
        return;
      }
    }
    setItems((current) => current.filter((item) => item.id !== id));
    removePersistedEdit(id);
    persistDeletedItem(id);
    setSelectedId(null);
  };

  const addImportedItem = useCallback((newItem) => {
    setItems((current) => {
      if (!current.some((item) => item.id === newItem.id)) return [...current, newItem];
      const { image, thumbnail, product, clothesOnly } = newItem;
      return current.map((item) => item.id === newItem.id ? { ...item, image, thumbnail, product, clothesOnly } : item);
    });
  }, []);

  function chooseView(nextView) {
    setSelectedId(null);
    setView(nextView);
    setMenuOpen(false);
  }

  return (
    <div className={`app-shell${selectedItem ? " has-selection" : ""}${menuOpen ? " menu-open" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && menuOpen && !selectedItem && !document.querySelector("dialog[open]")) {
          setMenuOpen(false);
          document.getElementById("wardrobe-menu-toggle")?.focus();
        }
      }}>
      <header className="wardrobe-controls">
        <button className="wardrobe-menu-toggle" id="wardrobe-menu-toggle" type="button" aria-expanded={menuOpen}
          aria-controls="wardrobe-menu" aria-label={menuOpen ? "Collapse side menu" : "Expand side menu"}
          onClick={() => setMenuOpen((open) => !open)}>
          {menuOpen ? <X size={21} aria-hidden="true" /> : <List size={22} aria-hidden="true" />}
        </button>
        <h1 className="wardrobe-brand">
          <button type="button" aria-label="Back to Wardrobe" onClick={() => {
            chooseView("wardrobe");
            setActiveType("all");
            window.scrollTo(0, 0);
          }}>
            <CoatHanger size={23} aria-hidden="true" /> Wardrobe
          </button>
        </h1>
        <span className="wardrobe-avatar" role="img" aria-label="Profile">
          <User size={23} weight="duotone" aria-hidden="true" />
        </span>
      </header>
      {menuOpen && <div className="app-menu-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
      <nav className="app-menu" id="wardrobe-menu" aria-label="Main menu">
        <button type="button" title="Wardrobe" aria-label="Wardrobe" aria-current={view === "wardrobe" ? "page" : undefined}
          onClick={() => chooseView("wardrobe")}>
          <CoatHanger size={22} aria-hidden="true" /> <span>Wardrobe</span>
        </button>
        <button type="button" title="Fit Viewer" aria-label="Fit Viewer" aria-current={view === "fit" ? "page" : undefined}
          onClick={() => chooseView("fit")}>
          <TShirt size={22} aria-hidden="true" /> <span>Fit Viewer</span>
        </button>
      </nav>
      <main className="gallery-pane">
        {view === "fit" ? (
          <>
            {error && <p className="status error" role="alert">{error}</p>}
            {loading ? <p className="status" role="status">Loading wardrobe</p> :
              <FitViewer itemsByType={itemsByType} onOpen={setSelectedId} />}
          </>
        ) : (
          <>
            <header className="gallery-header">
              <div className="gallery-meta-row">
                <p className="piece-count">{items.length} {items.length === 1 ? "piece" : "pieces"}</p>
              </div>
              <nav className="category-nav" aria-label="Filter wardrobe by item type">
                {TYPES.map((type) => (
                  <button
                    key={type.id}
                    type="button"
                    className={activeType === type.id ? "active" : ""}
                    onClick={() => chooseType(type.id)}
                    aria-pressed={activeType === type.id}
                  >
                    {type.label}
                  </button>
                ))}
              </nav>
            </header>

            {error && <p className="status error">{error}</p>}
            {!error && loading && <p className="status">Loading wardrobe</p>}
            {!error && !loading && !items.length && <p className="status empty">Add a photo or product link to save your first piece.</p>}

            {!!items.length && (activeType === "all" ? (
              <div className="gallery-rows">
                {[...ROW_TYPES, OTHER_TYPE].filter(({ id }) => itemsByType.has(id)).map(({ id, label }) => (
                  <section className="gallery-row" key={id} aria-labelledby={`gallery-row-${id}`}>
                    <h2 id={`gallery-row-${id}`}>{label}</h2>
                    <div className="gallery-row__items" role="group" aria-label={`${label} items`} tabIndex={0}>
                      {itemsByType.get(id).map((item) => galleryItem(item, true))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <section className="gallery-grid" aria-label={`${TYPE_MAP[activeType].label} wardrobe items`}>
                {itemsByType.get(activeType)?.map((item) => galleryItem(item))}
              </section>
            ))}
          </>
        )}
      </main>

      {selectedItem && <ItemViewer item={selectedItem} onClose={() => setSelectedId(null)} onSave={saveItem} onDelete={deleteItem} onPhotoChange={addImportedItem}
        onClothesOnlyChange={(id, clothesOnly) => setItems((current) => current.map((item) =>
          item.id === id ? { ...item, clothesOnly } : item))} />}
      <WardrobeImportFlow onImported={addImportedItem} />
    </div>
  );
}
