# Apollo and Sylphy architecture

## Product shape

Apollo and Sylphy are two separate Windows applications built from shared source. A product build fixes the companion identity at build time; the user interface has no persona switcher. Product IDs, display names, themes, prompts, and local data paths are distinct.

## Desktop and inference

- Electron hosts a React and TypeScript interface bundled with Vite.
- The Electron main process owns the local inference runtime, database, and filesystem operations.
- The main process starts a bundled llama.cpp server on loopback with a per-process API key. The renderer receives only typed chat and settings operations through a narrow preload bridge; it never receives the key or direct filesystem/runtime access.
- Apollo and Sylphy bundle the same pinned Qwen3-1.7B Q4_K_M GGUF and llama.cpp b13171 runtimes. The active model is recorded in `products/model-manifest.json`; the old LFM manifest remains available for local comparison but LFM is not packaged.
- The model is loaded from a local app resource path. Runtime startup does not download models or contact a service. It chooses the Vulkan runtime when NVIDIA reports at least 2.5 GiB of free VRAM and falls back to CPU if Vulkan startup fails.
- Responses pass through the main process before reaching the renderer. The server's `reasoning_content` field is discarded, so private thinking is never sent to the UI or stored in chat history. Visible answer text is streamed from `content`, with a filter for accidental `<think>…</think>` markers.
- Qwen uses its `/think` and `/no_think` per-turn controls: ordinary conversation defaults to non-thinking mode, while complex/code/exam questions use thinking mode. The composer includes an override for asking the model to think more deeply.

## Desktop companion

- Each product opens one separate transparent, frameless, taskbar-hidden pet window and keeps the full chat window available. A compact mini-chat window opens beside the pet. All windows use the same main-process `LocalModelRuntime`; there is no second model process.
- The pet and mini-chat load the same renderer bundle in isolated query-selected views. All renderer access goes through the validated preload IPC bridge. Mini-chat sends to the active conversation ID and reads/writes the same SQLite history as full chat. The desktop pet hides while its full chat/settings window is visible, then returns when that window is minimized or hidden, so the topmost character cannot cover settings or messages.
- Pet size, visibility, topmost preference, animation options, and screen position are stored in that product's existing SQLite settings table. Position is clamped to a connected display work area on move, restore, resize, and display changes. A tray menu restores a hidden pet or opens the app.
- The state controller handles idle, walking, sleeping, click, thinking, talking, happy, and error. CSS provides reduced-motion-aware breathing, movement, reaction, and typing-cloud animations. Gentle wandering is opt-in and pauses while chat windows are being used or a response is generating.
- Current Apollo and Sylphy artwork consists of one transparent portrait per character. True alternate blink/sleep poses and full-body walking sprites are not present; the asset folder, naming rules, frame dimensions, and missing poses are documented in [desktop-pet-assets.md](desktop-pet-assets.md). The current pet animates the supplied portraits without fabricating replacement art.

## Local data

SQLite lives in each product's own application-data directory. The database path is derived from the fixed product ID, so installing both products keeps profiles, conversations, memories, study data, and desktop-pet settings separate.

## Packaging

The distribution is one self-contained Windows NSIS `.exe` installer per product. Each installer includes the Electron application, CPU and Vulkan inference runtimes and their DLLs, the selected GGUF model, and Qwen and llama.cpp license texts. NSIS extracts these resources during installation; the installed app verifies the model hash before loading it. Runtime network access is not part of normal operation.

## Validated so far

- The pinned Qwen3-1.7B Q4_K_M GGUF is 1,282,439,264 bytes and SHA-256 `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`.
- llama.cpp's Windows x64 CPU and Vulkan runtimes are present locally. Both runtimes and the selected model are included in each installer.
- Both companion views are rendered from their respective single product build; the pet uses only the matching Apollo or Sylphy portrait.

## Still to validate

- Installer contents, resource extraction, and model-integrity recovery.
- Manual drag/click thresholds, tray recovery after hiding, display removal, and response synchronization between mini-chat and full chat on physical Windows displays.
- Native sleep/blink/walk character poses after the authored animation frames described in [desktop-pet-assets.md](desktop-pet-assets.md) are supplied.
- Memory, startup, response speed, and long-conversation behavior on representative 8 GB and 16 GB Windows laptops.
- Validate the final installer contents and model integrity on a clean Windows machine.
