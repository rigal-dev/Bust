# Bust

Full-viewport living ASCII portrait studies.

Live: https://rigal-dev.github.io/Bust/

## Adding new portraits

### Live in the browser
Drag and drop any image onto the page (or click **+ Add image**) to preview it live in the same ASCII engine and switch between studies with `←` / `→` or swipe.

### Permanently to the published gallery
Convert a portrait image and append it to `portraits.js`:

```bash
python3 scripts/add_portrait.py path/to/portrait.png --id 02 --title "Study II" --out portraits.js
```

Then commit and push `portraits.js` to `main`.
