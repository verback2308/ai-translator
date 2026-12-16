# AI Translator (Safari Web Extension)

Context-aware page translation via Azure OpenAI, plus local currency hints like `14 $ (≈ €9.00 / $10.00)`, shown as a small separate element so shop layouts do not break.

- `extension/` — the WebExtension (MV3, plain JS): `content.js` (DOM walk, chunking, applying text and hints),
  `background.js` (Azure OpenAI + exchange rates), `ui.html`/`ui.js` (toolbar popup and settings).
- Toolbar popup: **Translate page** (with currency hints) or **Currencies only**. Press again to restore the original text.
- Optional auto mode on page load (Settings): "Translate all except" or "Translate only" a list of languages; other
  pages get currency hints only. The language comes from `<html lang>`, checked against the text (en/ru are also
  guessed when it is missing or wrong). In "all except" mode en/ru are also skipped per text block, so a mixed feed
  (Reddit) translates only the foreign posts. Money detection is a separate small request that gets only the text nodes with digits and
  a currency symbol/code nearby (asked together with translation, the model attached amounts to the wrong items).
  Content the page renders later is translated as it appears.
- Exchange rates: `open.er-api.com`, cached for 24 h.

## 1. Azure OpenAI deployment

```bash
az account set -s "<subscription id>"
az group create -n rg-ai-translator -l eastus2
az cognitiveservices account create -n <name> -g rg-ai-translator -l eastus2 \
  --kind OpenAI --sku S0 --custom-domain <name> --yes
az cognitiveservices account deployment create -n <name> -g rg-ai-translator \
  --deployment-name gpt-4.1-mini --model-name gpt-4.1-mini --model-version 2025-04-14 \
  --model-format OpenAI --sku-name GlobalStandard --sku-capacity 100
az cognitiveservices account show -n <name> -g rg-ai-translator --query properties.endpoint -o tsv
az cognitiveservices account keys list -n <name> -g rg-ai-translator --query key1 -o tsv
```

Put endpoint, deployment name (`gpt-4.1-mini`), API version (`2024-10-21`) and key into the popup's **Settings**.

The Settings dropdown lists `gpt-4.1-mini`, `gpt-5.4-nano`, `gpt-4.1`, `gpt-5.4-mini`, `gpt-4.1-nano`: deploy the ones you want
under the same names (versions: 4.1 family `2025-04-14`, 5.4 family `2026-03-17`). gpt-5.x run with `reasoning_effort: none`.
Translations and detected amounts are cached per site, language and model in `storage.local` (saved after every chunk).

## 2. Build the Safari app

```bash
xcrun safari-web-extension-converter extension --macos-only --app-name "AI Translator" \
  --bundle-identifier local.aitranslator --project-location build --no-open --force
```

It exits non-zero because of the missing icons warning; that is fine. The Xcode project references `extension/`
directly, so after code changes only the build step is needed:

```bash
xcodebuild -project "build/AI Translator/AI Translator.xcodeproj" -scheme "AI Translator" \
  -configuration Release -derivedDataPath build/dd CODE_SIGN_IDENTITY=- build
open "build/dd/Build/Products/Release/AI Translator.app"
```

Or open the generated `.xcodeproj` in Xcode and press Run.

## 3. Enable in Safari

1. Safari → Settings → Advanced → *Show features for web developers*.
2. Settings → Developer → *Allow unsigned extensions* (resets on every Safari restart).
3. Safari → Settings → Extensions → enable **AI Translator** and allow it on all websites
   (needed for auto-translate and for the Azure and rates hosts).

## Test

```bash
node test.js
```
