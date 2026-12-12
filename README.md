<div align="center">

# Wardrobe

Browse your wardrobe and shuffle outfit combinations from your own clothes.

[![License: MIT](https://img.shields.io/badge/license-MIT-191919?style=flat-square)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-191919?style=flat-square)](package.json)

[See the original post →](https://x.com/thijs/status/2076812846793650485)

</div>

![Wardrobe gallery](docs/screenshots/gallery.png)

![Modeled wardrobe editor](docs/screenshots/editor.png)

## Quick start

```bash
git clone https://github.com/semi-colonel/wardrobe.git
cd wardrobe
npm install
npm run dev
```

Open [localhost:5173](http://localhost:5173).

## Add and browse clothes

- In **Wardrobe**, use **Add clothes** to upload a garment photo or paste a product link, load its listing photos, and save the one you choose. For a photo, enter the name and category. You can also drop or paste a photo.
- In **Fit Viewer**, shuffle a top, bottom, and pair of shoes from your saved items.
- Photos and item details are stored in `data/`. Set `WARDROBE_DATA_DIR` to use another directory.
- Photo uploads are resized locally. Link imports read product information and photos from the retailer. Westside product links and saved retailer HTML are supported.

## License

[MIT](LICENSE)
