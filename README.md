# Djin AI companions

Apollo and Sylphy are being built as two independent, local-first Windows companions from a shared Electron, React, and TypeScript codebase.

## Development

Requirements: Node.js 22.12 or newer, npm, and the Windows x64 inference assets in `.local-inference/`.

```powershell
npm install
npm run dev:apollo
# or
npm run dev:sylphy
```

Each development command builds a fixed companion identity. Apollo and Sylphy keep separate app data and conversation databases.

The companion appears on the desktop at launch. Drag it to move; single-click opens mini-chat; double-click opens the full app; right-click opens sleep, position, settings, hide, and exit actions. The tray icon can restore a hidden companion. Pet settings and its desktop position are stored locally with that product's chat data. See [desktop pet asset requirements](docs/desktop-pet-assets.md) for current portrait limitations and the future sprite format.

## Windows installers

The installer bundles Qwen3-1.7B Q4_K_M and the llama.cpp CPU and Vulkan runtimes. Verify `.local-inference/qwen3-1.7b-q4_k_m.gguf` against `products/model-manifest.json` before building. Model and runtime license texts are included under `licenses/` in each installer.

After the local model and runtime have been prepared and verified:

```powershell
npm run dist:apollo
npm run dist:sylphy
```

The output is one NSIS installer executable per product. It includes the single Qwen model and both inference runtimes; normal app use does not download or contact an AI service. At startup, the app uses Vulkan when an NVIDIA GPU has enough free VRAM and falls back to CPU if Vulkan fails.

See [the model manifest](products/model-manifest.json), [the retained LFM manifest](products/lfm2.5-model-manifest.json), and [the architecture notes](docs/architecture.md) for the selected model and runtime design.
