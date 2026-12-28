# Road routing for delivery: local setup

Delivery arrival times and the road line on the maps come from one place: **the backend**, which asks an
OSRM-compatible routing server. The Android app, the student pages and the Messwala dashboard never talk to a routing
server themselves. With no routing server the product still works, and says so (see "Without a routing server").

Nothing here is deployed by this repository. This is how to run routing on a development machine.

## What you need

- Podman or Docker (rootless Podman is fine).
- About 2 GB of free RAM while the road graph is built (the build peaks near 1.4 GB), then about 1 GB to run it.
- About 1 GB of disk for the map extract, the clipped Maharashtra extract and the built graph.

## One-time: build the road graph (Maharashtra)

Keep this directory **outside** the repository (the data is large and is not source code).

```sh
mkdir -p ~/aaharvatika-gps-osrm/data && cd ~/aaharvatika-gps-osrm

# 1. OpenStreetMap data for western India (Geofabrik, ODbL licence).
curl -L -o data/western-zone.osm.pbf https://download.geofabrik.de/asia/india/western-zone-latest.osm.pbf

# 2. Clip it to Maharashtra's bounding box (west,south,east,north).
podman run --rm -v ./data:/data:Z docker.io/iboates/osmium \
  extract -b 72.6,15.6,80.9,22.1 /data/western-zone.osm.pbf -o /data/maharashtra.osm.pbf --overwrite

# 3. Build the car-profile graph (multi-level Dijkstra).
IMG=ghcr.io/project-osrm/osrm-backend:latest
R="podman run --rm -v ./data:/data:Z $IMG"
$R osrm-extract -p /opt/car.lua --threads 2 /data/maharashtra.osm.pbf
$R osrm-partition /data/maharashtra.osrm
$R osrm-customize /data/maharashtra.osrm
```

Use a **current** OSRM image. The old `osrm/osrm-backend` image on Docker Hub is years out of date.

## Run it (local only)

```sh
podman run -d --name aaharvatika-osrm -p 127.0.0.1:5000:5000 -v ./data:/data:Z \
  ghcr.io/project-osrm/osrm-backend:latest \
  osrm-routed --algorithm mld --max-table-size 50 /data/maharashtra.osrm
```

`127.0.0.1:5000` keeps it off the network. Stop it with `podman stop aaharvatika-osrm`.

Check it:

```sh
curl 'http://127.0.0.1:5000/route/v1/driving/73.8553,18.5308;73.8077,18.5074?overview=false'
# "code":"Ok" with a distance and duration
```

## Point the backend at it

In the backend's environment (for example your own `backend/.env`; this change does not edit it):

```
OSRM_BASE_URL=http://127.0.0.1:5000
# OSRM_TIMEOUT_MS=2500
```

Restart the backend. Nothing needs changing in the web app or the Android app.

## What the backend does with it

- Asks for one route per request (`overview=simplified`, GeoJSON), at most 25 points, with a 2.5 s limit.
- Remembers an answer for 20 s, so many screens watching one trip cost one routing request. A failure is never remembered.
- Sends clients the road line and the times it worked out, so every screen shows the same number.

### The arrival-time rule (the same for every client)

- With a road route: the **longer** of the road's own driving time and the road distance at the partner's recent moving
  speed (never less than 1 minute). So a slow rider is not promised a car's time.
- Without a road route: straight-line distance x 1.3 at the partner's recent moving speed, or **no estimate** if there
  is no recent moving speed.
- No estimate at all unless the partner's position is fresh (120 s), a destination exists, the student is the next
  stop, and the trip is under 3 hours.

## Without a routing server

Unset `OSRM_BASE_URL`, or stop the server: the backend falls back to the straight-line rule above, the dashboard and
the Android app draw a dashed straight guide and say "road route not available right now", and no screen invents a
road time. An outage of the routing server never breaks tracking.

## Do not use the public demo servers

`router.project-osrm.org` and `routing.openstreetmap.de` forbid commercial or heavy use. Run your own. For production
this means a server the business operates (or a paid routing provider) is a deployment decision for later; this
document only covers a local one.

## Other states and cities

To cover more of India, build from a larger extract (the whole `india-latest.osm.pbf` needs several times the memory).
Clip to the areas you serve with the same `osmium extract -b` step.

## Map tiles (separate from routing)

The street map on the web dashboard and in the Android app is drawn from vector tiles. By default both use OpenFreeMap
(`https://tiles.openfreemap.org/styles/liberty`, OpenStreetMap data), which needs no key and states that it is provided
without a service guarantee. The web dashboard reads `VITE_MAP_STYLE_URL` (an `https` MapLibre style URL, or `off` to use
only the simple built-in map). If the tiles cannot load, the dashboard shows the simple map instead of a blank box.
