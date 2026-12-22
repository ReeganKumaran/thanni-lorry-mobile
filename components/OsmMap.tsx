import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

import { MapUnavailable } from "./MapUnavailable";
import { colors, radius } from "../constants/theme";

type Props = {
  latitude: number;
  longitude: number;
  /** Fired when the traveller taps or drags the pin. */
  onPick: (latitude: number, longitude: number) => void;
  /** Circle drawn around the pin, matching the saved-place radius. */
  radiusMeters?: number;
};

/**
 * An OpenStreetMap picker: Leaflet in a WebView.
 *
 * Leaflet over raw OSM tiles needs no API key and no vendor account, unlike a
 * native maps component on Android. Attribution is required by the OSM tile
 * usage policy and is rendered in the corner.
 */
function buildHtml(lat: number, lng: number, metres: number): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map { margin: 0; height: 100%; width: 100%; background: ${colors.surfaceMuted}; }
  .leaflet-control-attribution { font-size: 10px; }
</style>
</head>
<body>
<div id="map"></div>
<script>
  // The library comes from the network, so it can be missing. Say so, rather
  // than leaving an empty box.
  window.auraMapFailed = function () {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ failed: true }));
    }
  };
</script>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" onerror="auraMapFailed()"></script>
<script>
  (function () {
    if (!window.L) return;

    var send = function (lat, lng) {
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ lat: lat, lng: lng }));
      }
    };

    var map = L.map('map', { zoomControl: true }).setView([${lat}, ${lng}], 16);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);

    var marker = L.marker([${lat}, ${lng}], { draggable: true }).addTo(map);
    var ring = L.circle([${lat}, ${lng}], {
      radius: ${metres}, color: '${colors.statusInfo}', weight: 1, fillOpacity: 0.08
    }).addTo(map);

    var move = function (latlng) {
      marker.setLatLng(latlng);
      ring.setLatLng(latlng);
      send(latlng.lat, latlng.lng);
    };

    map.on('click', function (e) { move(e.latlng); });
    marker.on('dragend', function () { move(marker.getLatLng()); });

    window.auraSetRadius = function (metres) {
      ring.setRadius(metres);
      map.fitBounds(ring.getBounds(), { padding: [24, 24], maxZoom: 17 });
    };

    // Let React Native recentre the pin after a search.
    window.auraSetCenter = function (lat, lng) {
      var latlng = L.latLng(lat, lng);
      map.setView(latlng, 17);
      marker.setLatLng(latlng);
      ring.setLatLng(latlng);
    };
  })();
</script>
</body>
</html>`;
}

export function OsmMap({ latitude, longitude, onPick, radiusMeters = 150 }: Props) {
  const webviewRef = useRef<WebView>(null);
  const lastSentRef = useRef<string>("");
  const [failed, setFailed] = useState(false);
  // Changing the key mounts a fresh WebView: reload() has no URL to go back to
  // when the page was handed over as a string.
  const [attempt, setAttempt] = useState(0);

  // Rebuilding the HTML would reload the map, losing the traveller's zoom and
  // pan. Build it once from the opening position and push later moves in.
  const html = useMemo(
    () => buildHtml(latitude, longitude, radiusMeters),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Recentring is a side effect, so it belongs in an effect: calling into the
  // WebView during render fires on renders React may never commit, and runs
  // twice under Strict Mode.
  useEffect(() => {
    const key = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
    if (key === lastSentRef.current) return;
    lastSentRef.current = key;
    webviewRef.current?.injectJavaScript(
      `window.auraSetCenter && window.auraSetCenter(${latitude}, ${longitude}); true;`,
    );
  }, [latitude, longitude]);

  // Resizing the ring reframes the map, so the whole circle stays visible.
  useEffect(() => {
    webviewRef.current?.injectJavaScript(
      `window.auraSetRadius && window.auraSetRadius(${radiusMeters}); true;`,
    );
  }, [radiusMeters]);

  return (
    <View style={styles.container}>
      <WebView
        key={attempt}
        ref={webviewRef}
        originWhitelist={["*"]}
        source={{ html }}
        style={styles.webview}
        javaScriptEnabled
        domStorageEnabled
        // Leaflet's attribution is a real link. Letting the WebView follow it
        // navigates the map away — mid-journey that replaces the live map with
        // a web page. Only the inline document may load.
        onShouldStartLoadWithRequest={(request) =>
          request.url === "about:blank" || request.url.startsWith("data:")
        }
        // Anything injected before the page was ready went nowhere, so the
        // pin could sit in one place while the address and the save button
        // meant another. Put it where it belongs once there is a map.
        onLoadEnd={() => {
          webviewRef.current?.injectJavaScript(
            `window.auraSetCenter && window.auraSetCenter(${latitude}, ${longitude});` +
              `window.auraSetRadius && window.auraSetRadius(${radiusMeters}); true;`,
          );
        }}
        onMessage={(event) => {
          try {
            const { lat, lng, failed: missing } = JSON.parse(event.nativeEvent.data);
            if (missing === true) {
              setFailed(true);
              return;
            }
            if (typeof lat === "number" && typeof lng === "number") {
              lastSentRef.current = `${lat.toFixed(6)},${lng.toFixed(6)}`;
              onPick(lat, lng);
            }
          } catch {
            // A malformed message from the page is not worth surfacing.
          }
        }}
      />

      {failed ? (
        <MapUnavailable
          detail="Check your connection. You can still search for an address above."
          onRetry={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    // The picker gives the map the screen, so this is only a floor for small
    // devices — high enough to be usable, low enough to leave the footer room.
    minHeight: 200,
    borderRadius: radius.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.border,
  },
  webview: {
    flex: 1,
    backgroundColor: colors.surfaceMuted,
  },
});
