// Finding a broadcastr server and checking that an address is one.
//
// Both use what the server already offers every app (packages/server/src/server.ts): it answers
// "broadcastr?" sent to the local network on UDP port 7709, and /api/status needs no sign-in and
// says "app": "broadcastr". Everything that comes back is a stranger's word until checked: a
// name is only ever shown as text, and a port has to be a port. (As the Xbox app's Servers.cs.)
package app.broadcastr.tv;

import android.net.Uri;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

final class Servers {
  private Servers () {}

  static final int DEFAULT_PORT = 7700;
  private static final int DISCOVERY_PORT = 7709;
  private static final String HELLO = "broadcastr?";

  /** A server that answered on the network */
  static final class Found {
    final String url;
    final String name;
    Found (String url, String name) { this.url = url; this.name = name; }
  }

  /** Why an address isn't a broadcastr server: the words to show come from the app's strings */
  enum Problem { NOT_BROADCASTR, NO_ANSWER }

  /**
   * What someone typed, as an origin: "192.168.1.20" becomes "http://192.168.1.20:7700".
   * Throws IllegalArgumentException when it is not an address.
   */
  static String normalize (String input) {
    String text = input == null ? "" : input.trim();
    while (text.endsWith("/")) text = text.substring(0, text.length() - 1);
    if (text.isEmpty()) throw new IllegalArgumentException("empty");
    String lower = text.toLowerCase(Locale.ROOT);
    if (!lower.startsWith("http://") && !lower.startsWith("https://")) text = "http://" + text;
    try {
      URI uri = new URI(text);
      String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
      String host = uri.getHost();
      if (host == null || host.isEmpty()) throw new IllegalArgumentException("no host");
      // Typed without a port: broadcastr's own, not the web's 80
      int port = uri.getPort();
      if (port == -1) port = scheme.equals("http") ? DEFAULT_PORT : 443;
      return origin(scheme, host, port);
    } catch (java.net.URISyntaxException e) {
      throw new IllegalArgumentException(e);
    }
  }

  /** scheme://host:port, leaving out a port that is the scheme's own (as a browser writes an origin) */
  static String origin (String scheme, String host, int port) {
    boolean usual = (scheme.equals("http") && port == 80) || (scheme.equals("https") && port == 443);
    String h = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;
    return scheme + "://" + h.toLowerCase(Locale.ROOT) + (usual ? "" : ":" + port);
  }

  /** An origin as people say it: without "http://" */
  static String shortName (String origin) {
    if (origin == null) return "";
    return origin.startsWith("http://") ? origin.substring(7) : origin;
  }

  /** Is this address on the server at that origin? */
  static boolean sameOrigin (Uri address, String origin) {
    if (address == null || origin == null || address.getScheme() == null || address.getHost() == null) return false;
    String scheme = address.getScheme().toLowerCase(Locale.ROOT);
    int port = address.getPort();
    if (port == -1) port = scheme.equals("https") ? 443 : 80;
    return origin(scheme, address.getHost(), port).equals(origin);
  }

  /** Asks the address whether it is a broadcastr server: null when it is. Not on the main thread. */
  static Problem test (String origin) {
    HttpURLConnection http = null;
    try {
      http = (HttpURLConnection) new URL(origin + "/api/status").openConnection();
      http.setConnectTimeout(6000);
      http.setReadTimeout(6000);
      http.setInstanceFollowRedirects(false);
      if (http.getResponseCode() != 200) return Problem.NOT_BROADCASTR;
      String text = read(http.getInputStream(), 64 * 1024);
      JSONObject status = new JSONObject(text);
      return "broadcastr".equals(status.optString("app")) ? null : Problem.NOT_BROADCASTR;
    } catch (org.json.JSONException e) {
      return Problem.NOT_BROADCASTR;
    } catch (Exception e) {
      return Problem.NO_ANSWER;
    } finally {
      if (http != null) http.disconnect();
    }
  }

  /** Asks the local network "is there a broadcastr server here?" and collects the answers. Not on the main thread. */
  static List<Found> discover () {
    List<Found> found = new ArrayList<>();
    try (DatagramSocket socket = new DatagramSocket()) {
      socket.setBroadcast(true);
      socket.setSoTimeout(250);
      byte[] hello = HELLO.getBytes(StandardCharsets.UTF_8);
      InetAddress everyone = InetAddress.getByName("255.255.255.255");
      byte[] buffer = new byte[2048];
      // Asked twice: the first can be lost while the network wakes up
      for (int ask = 0; ask < 2; ask++) {
        socket.send(new DatagramPacket(hello, hello.length, everyone, DISCOVERY_PORT));
        long until = System.currentTimeMillis() + (ask == 0 ? 500 : 1300);
        while (System.currentTimeMillis() < until) {
          DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
          try {
            socket.receive(packet);
          } catch (SocketTimeoutException e) {
            continue;
          }
          Found server = answer(packet);
          if (server == null) continue;
          boolean known = false;
          for (Found f : found) if (f.url.equals(server.url)) known = true;
          if (!known) found.add(server);
        }
      }
    } catch (Exception e) {
      // No network, or it doesn't allow asking everyone: the address can still be typed
    }
    return found;
  }

  /** One answer, if it is one we understand (anything else is somebody else's traffic on this port) */
  private static Found answer (DatagramPacket packet) {
    try {
      String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8);
      JSONObject answer = new JSONObject(text);
      if (!answer.has("broadcastr")) return null;
      int port = answer.optInt("port", 0);
      if (port < 1 || port > 65535) return null;
      String host = packet.getAddress().getHostAddress();
      if (host == null) return null;
      // (an IPv6 address carries the network it came in on: not part of an address to visit)
      int scope = host.indexOf('%');
      if (scope >= 0) host = host.substring(0, scope);
      String name = answer.optString("name", host).replaceAll("[\\p{Cntrl}]", " ").trim();
      if (name.isEmpty()) name = host;
      if (name.length() > 60) name = name.substring(0, 60);
      return new Found(origin("http", host, port), name);
    } catch (Exception e) {
      return null;
    }
  }

  private static String read (InputStream in, int max) throws java.io.IOException {
    try (InputStream stream = in) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] chunk = new byte[4096];
      int n;
      while ((n = stream.read(chunk)) > 0) {
        if (out.size() + n > max) throw new java.io.IOException("too long");
        out.write(chunk, 0, n);
      }
      return out.toString("UTF-8");
    }
  }
}
