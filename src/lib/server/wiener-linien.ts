import type { RouteRes, Station, Vehicle } from "../../types/api";
import type {
  DepartureTime,
  Monitor,
  MonitorRes,
  TrafficInfo,
} from "../../types/wiener_linien";
import Route from "@/lib/route";

const cachedRoutes = new Map<string, RouteRes>();

export function getVehicleId(
  route: string,
  currentStopId: number | null,
  nextStopId: number,
  currentVehicles: Vehicle[],
) {
  const cachedRoute = getCachedRoute(route);
  if (!cachedRoute) return crypto.randomUUID();

  const existingTrain = cachedRoute.vehicles.find(
    (train) =>
      (train.nextStopId === nextStopId || train.nextStopId === currentStopId) &&
      !currentVehicles.map((t) => t.id).includes(train.id),
  );

  return existingTrain ? existingTrain.id : crypto.randomUUID();
}

const BASE_URL =
  "https://www.wienerlinien.at/ogd_realtime/monitor?activateTrafficInfo=stoerunglang&";
const MAX_STOPS = 400;

export async function fetchMonitors(routesStr: string[]) {
  const stopIds = new Set<number>();
  for (const routeStr of routesStr) {
    for (const id of Route.fromString(routeStr).getDirection().stops) {
      stopIds.add(id);
    }
  }

  const ids = [...stopIds];
  const chunks = Array.from(
    { length: Math.ceil(ids.length / MAX_STOPS) },
    (_, i) => ids.slice(i * MAX_STOPS, (i + 1) * MAX_STOPS),
  );

  const answers: MonitorRes[] = [];
  for (const chunk of chunks) {
    const url = BASE_URL + chunk.map((id) => `stopId=${id}`).join("&");
    if (import.meta.env.DEV) console.log(`Refetching ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Monitor API responded ${res.status}`);
    answers.push(await res.json());
  }

  return {
    data: {
      monitors: answers.flatMap((a) => a.data.monitors),
      trafficInfos: [
        ...new Map(
          answers
            .flatMap((a) => a.data.trafficInfos ?? [])
            .map((t) => [t.name, t]),
        ).values(),
      ],
    },
    message: answers[0]?.message,
  } as MonitorRes;
}

export function getCachedRoute(routeStr: string) {
  return cachedRoutes.get(routeStr);
}

export function deleteCachedRoute(routeStr: string) {
  cachedRoutes.delete(routeStr);
}

export function parseRoute(monitorRes: MonitorRes, routeStr: string) {
  const route = Route.fromString(routeStr);
  const { stations, vehicles } = parseCoordinates(
    monitorRes.data.monitors,
    route,
  );
  const trafficInfos = monitorRes.data.trafficInfos
    ? parseTrafficInfos(monitorRes.data.trafficInfos, route)
    : [];

  const routeRes = {
    stations,
    vehicles,
    trafficInfos,
    lastUpdate: new Date().toISOString(),
  };
  cachedRoutes.set(route.toString(), routeRes);

  return routeRes;
}

const getNextDepatureDate = (departure: DepartureTime) =>
  departure.timeReal
    ? new Date(departure.timeReal).toISOString()
    : new Date(Date.now() + departure.countdown * 60 * 1000).toISOString();

export function parseCoordinates(monitors: Monitor[], route: Route) {
  const stops = route.getDirection().stops;

  // Get train coordinates
  const stations: Station[] = [];
  const vehicles: Vehicle[] = [];
  for (let i = 1; i < stops.length; i++) {
    const stopId = stops[i];
    const previousStopId = stops[i - 1];

    const [previousMonitor, monitor] = [previousStopId, stopId].map((id) =>
      monitors.find(
        (monitor) =>
          monitor.locationStop.properties.attributes.rbl === id &&
          monitor.lines[0].lineId == Number.parseInt(route.getLineId()) &&
          (i == stops.length - 1 ||
            monitor.lines[0].direction == route.getDirectionStr()), // Last stop is always in the other direction
      ),
    );
    if (!monitor || !previousMonitor) continue; // skip, if one of them are missing

    const departure = monitor.lines[0].departures.departure[0];
    const previousDepature = previousMonitor.lines[0].departures.departure[0];
    if (!departure || !previousDepature) continue; // skip, if there is no departure to place a train with

    const [prvLng, prvLat] = previousMonitor.locationStop.geometry.coordinates;
    const [lng, lat] = monitor.locationStop.geometry.coordinates;

    if (!(prvLng && prvLat && lng && lat)) continue; // skip, if we don't have coordinates

    // Save station coordinates
    if (i == 1) {
      stations.push({
        id: previousMonitor.locationStop.properties.attributes.rbl,
        description: previousMonitor.locationStop.properties.title,
        nextDepature: getNextDepatureDate(previousDepature.departureTime),
        coordinates: [prvLat, prvLng],
        barrierFree: previousDepature.vehicle?.barrierFree ?? false,
      });
    }

    stations.push({
      id: monitor.locationStop.properties.attributes.rbl,
      description: monitor.locationStop.properties.title,
      nextDepature: getNextDepatureDate(departure.departureTime),
      coordinates: [lat, lng],
      barrierFree: departure.vehicle?.barrierFree ?? false,
    });

    if (departure.departureTime.countdown == 0) {
      const nextStopId = i !== stops.length - 1 ? stops[i + 1] : stops[i];

      // Train at current stop
      vehicles.push({
        id: getVehicleId(route.toString(), stopId, nextStopId, vehicles),
        description: `At ${monitor.locationStop.properties.title}`,
        arrivingAt: null,
        previousCoords: [lat, lng],
        nextCoords: [lat, lng],
        barrierFree: departure.vehicle?.barrierFree ?? false,
        currentStopId: stopId,
        nextStopId,
      });
    } else if (
      previousDepature.departureTime.countdown >=
      departure.departureTime.countdown
    ) {
      // Train between previous and current stop
      vehicles.push({
        id: getVehicleId(route.toString(), null, stopId, vehicles),
        description: `Next stop: ${monitor.locationStop.properties.title}`,
        arrivingAt: getNextDepatureDate(departure.departureTime),
        previousCoords: [prvLat, prvLng],
        nextCoords: [lat, lng],
        barrierFree: departure.vehicle?.barrierFree ?? false,
        currentStopId: null,
        nextStopId: stopId,
      });
    }
  }

  return { stations, vehicles };
}

export function parseTrafficInfos(trafficInfos: TrafficInfo[], route: Route) {
  const stopIds = route.getDirection().stops;
  const label = route.getLine().lineLabel;

  // the API sends either relatedLines (line labels) or relatedStops, sometimes neither
  const related = trafficInfos.filter(
    (info) =>
      info.relatedLines?.includes(label) ||
      info.relatedStops?.some((id) => stopIds.includes(id)),
  );
  const byName = new Map(related.map((info) => [info.name, info] as const));

  return [...byName.values()];
}
