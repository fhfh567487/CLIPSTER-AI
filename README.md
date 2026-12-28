# CLIPSTER AI

Windows desktop app for capturing public live streams and preparing the source material for AI highlight detection.

## Current preview
- Electron desktop interface
- Twitch / YouTube public live URL input (support depends on yt-dlp)
- Start/stop capture and choose output folder
- Bundled yt-dlp and FFmpeg in the Windows installer
- GitHub Actions builds a Windows NSIS installer on every push to main

## Download
Open **Actions → Build Windows EXE → latest successful run → Artifacts** and download `CLIPSTER-AI-Windows`.

## Development
Requires Node.js 20+.
```powershell
npm install
npm start
```

## Important
This preview records the live stream. Automatic highlight detection, chat/emotion analysis, animated subtitles, vertical reframing and gameplay inserts are planned next and are not implemented yet. Use only streams you are authorized to record and comply with each platform's terms.
