# Open Bug Notebook

A lightweight, self-hosted bug tracker by [sovIT.xyz](https://sovit.xyz). No accounts, no databases — just a shared notebook for your team to report and track bugs.

## Features

- No sign-up required — just enter your name
- Report bugs with severity, steps to reproduce, and screenshots
- Paste or upload screenshots (compressed automatically)
- Comment on bugs with image support
- Filter by status: open, confirmed, fixed, wontfix
- Shared across all users via a lightweight JSON backend
- Dark theme with monospace typography

## Quick Start

```bash
docker compose up -d
```

The bug notebook will be available at `http://localhost:8090`.

## Architecture

- **Frontend**: Single HTML file with inline React + Tailwind CSS (via CDN)
- **Backend**: Zero-dependency Node.js server (~60 lines), stores bugs in a JSON file
- **Proxy**: Nginx serves the frontend and proxies API calls

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `4000` | Backend server port |
| `BUG_DB_PATH` | `data/bugs.json` (next to `server.js`) | Path of the JSON data file |

Data is persisted in a Docker volume (`bugs-data`).

## API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/bugs` | List all bugs |
| `POST` | `/bugs` | Create a bug (`409` if the id already exists) |
| `PUT` | `/bugs/:id` | Merge fields into a bug (`comments` is ignored; `404` if unknown) |
| `POST` | `/bugs/:id/comments` | Append a comment and return the updated bug (`404` if unknown) |

The frontend reaches these through the Nginx proxy under `/api` (e.g. `/api/bugs`).

## License

MIT
