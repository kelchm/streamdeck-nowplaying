# Stream Deck Now Playing Plugin

A Stream Deck plugin that displays currently playing music with album art from any media player on Windows or macOS.

## Current Status

✅ **Working:**
- Real-time song title & artist display
- Play/pause toggle on key press
- Plugin loads and connects to Stream Deck
- Responsive updates when music changes
- Cross-platform compatible on Windows and macOS

❓ **Album Art:** Limited support - depends on media player providing artwork through system APIs. Some players (Spotify) may provide this, others may not.

## Features

- 🎵 **Real-time Updates**: Automatically updates when your music changes
- 🖼️ **Album Art**: Displays album artwork on the Stream Deck key
- 🎮 **Play/Pause Control**: Press the key to toggle play/pause
- 🔄 **Cross-Platform**: Works with Spotify, iTunes, Windows Media Player, and other media players
- 📊 **Track Info**: Shows song name and artist on the key
- 🧩 **Album Art Grid**: Spans one cover across an aligned 2×2, 3×3, or 4×4 block of keys

## Requirements

- Stream Deck software (version 7.1 or later), which manages the plugin's Node.js 24 runtime
- A media player that supports system media controls

## Installation

### For Development/Testing

Use Node.js 24 to build and test the plugin.

1. **Clone or download this repository**
   ```bash
   git clone <repository-url>
   cd streamdeck-nowplaying
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Build the plugin**
   ```bash
   npm run build
   ```

4. **Link to Stream Deck**
   
   Create a symbolic link from your Stream Deck plugins folder to this directory:
   
   **Windows (PowerShell as Administrator):**
   ```powershell
   New-Item -ItemType SymbolicLink -Path "$env:APPDATA\Elgato\StreamDeck\Plugins\com.streamdeck.nowplaying.sdPlugin" -Target "$(Get-Location)"
   ```
   
   **macOS:**
   ```bash
   ln -s "$(pwd)" ~/Library/Application\ Support/com.elgato.StreamDeck/Plugins/com.streamdeck.nowplaying.sdPlugin
   ```

5. **Restart Stream Deck software**

### For Production

1. Build the plugin: `npm run build`
2. Package as `.streamDeckPlugin` file (requires Stream Deck CLI or manual packaging)
3. Double-click the `.streamDeckPlugin` file to install

## Usage

1. Open Stream Deck software
2. Find "Now Playing" in the Media category
3. Drag it to a key on your Stream Deck
4. Play some music in any supported media player
5. The key will automatically update with:
   - Album artwork
   - Song name
   - Artist name

**Press the key** to toggle play/pause

### Encoder LCD

Place the **Now Playing - LCD** action on two encoder slots. The plugin
automatically assigns the left and right portions of the visualization from
their physical order, regardless of which action was added first or which
encoder columns they occupy. Additional instances form subsequent pairs.

Rotate either encoder to seek through the current track.

### Album Art Grid

1. Find **Album Art 2x2**, **Album Art 3x3**, or **Album Art 4x4** in the Media category and choose a size that fits your device.
2. Drag that same action onto every key in one aligned block of its stated size. On Stream Deck XL, for example, a 4×4 block can occupy columns 1–4 or columns 5–8.
3. Play a track with artwork. Each action automatically selects its tile from its physical key position.

The block may begin at any key as long as the complete square fits on the device. Incomplete blocks retain the regular action icon instead of displaying duplicated or misordered tiles.

Any key in the mosaic toggles play/pause. The current cover remains visible while paused; when artwork is unavailable, the keys display one shared idle image. The renderer selects published key and seam geometry for Stream Deck Classic, Mini, XL, +, Neo, and + XL. Other, virtual, and future devices use a safe no-gap fallback instead of guessed hardware measurements.

## Development

### File Structure

```
streamdeck-nowplaying/
├── manifest.json          # Plugin manifest for Stream Deck
├── src/
│   ├── actions/          # SDK actions and render coordination
│   ├── media/            # Native media lifecycle and timeline logic
│   ├── rendering/        # LCD, key-grid, and image renderers
│   ├── config.ts         # Action IDs and runtime constants
│   ├── plugin.ts         # Plugin composition and registration
│   └── types.ts          # Shared TypeScript types
├── assets/               # Icons and images
│   ├── action.png
│   ├── category.png
│   └── plugin.png
├── bin/                  # Compiled plugin files
├── scripts/              # Portable build/install helpers
├── test/                 # Unit, renderer, and dependency smoke tests
├── tsconfig.json         # TypeScript build configuration
└── package.json
```

### Build and Test

```bash
# Build once
npm run build

# Rebuild and run the automated tests
npm test
```

### How It Works

The plugin uses:
- **node-nowplaying**: A cross-platform Node.js library that monitors system media players
- **@elgato/streamdeck**: Official Elgato Stream Deck SDK for Node.js

The runtime is organized around three responsibilities:
- **Actions** translate Stream Deck SDK events into application operations.
- **Media** owns the native subscription, playback commands, and timeline projection.
- **Rendering** creates paired LCD images and cached, device-aware album-art grids.

The render coordinator serializes and throttles updates so stale artwork or metadata cannot overwrite a newer track. It updates Stream Deck in real-time with:
- Current track information (title, artist, album)
- Album artwork (automatically fetched as base64 thumbnail)
- Playback state (playing/paused)

## Supported Media Players

Works with any player that integrates with the system media controls:
- **Windows**: Spotify, iTunes, Windows Media Player, Groove Music, VLC, etc.
- **macOS**: Spotify, Apple Music, iTunes, VLC, etc.

## Troubleshooting

### Plugin doesn't appear in Stream Deck

- Make sure you restarted the Stream Deck software after installation
- Check that the symbolic link was created correctly
- Verify `manifest.json` exists in the plugin directory

### No track information showing

- Ensure you have music playing in a supported media player
- Check the Stream Deck logs: `%APPDATA%\Elgato\StreamDeck\logs` (Windows)
- Try pressing play/pause in your media player to trigger an update

### Album art not displaying

- Some media players may not provide album artwork through system APIs
- The plugin will still show track information even without artwork

## License

MIT

## Credits

Built with:
- [node-nowplaying](https://github.com/JoeyEamigh/nowplaying) by JoeyEamigh
- [Stream Deck SDK](https://docs.elgato.com/sdk/) by Elgato
