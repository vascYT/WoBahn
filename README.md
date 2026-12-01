# 🚉 WoBahn
A web app that displays the approximate locations of all metro lines in Vienna. Built with Astro, MapLibre & Server-Sent Events.

## Development

```sh
pnpm install
pnpm updateLines # writes src/assets/lines.json, which is not committed
pnpm dev
```

`updateLines` downloads the line, route and stop exports from Wiener Linien. The
Docker build and the CI type check run it themselves, so the file only has to be
created once locally.

## Credits
- [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Data Source: [Stadt Wien](https://data.wien.gv.at)