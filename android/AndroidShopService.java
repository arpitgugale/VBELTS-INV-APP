package com.beltstock.inventory;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public final class AndroidShopService extends Service {
    public static final String START = "com.beltstock.inventory.START_HOST";
    public static final String STOP = "com.beltstock.inventory.STOP_HOST";
    private static final String CHANNEL = "beltstock-server";
    private static final int MAX_BODY = 32 * 1024 * 1024;
    private final ExecutorService clients = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean running;
    private volatile boolean starting;
    private AndroidShopStore store;
    private ServerSocket listener;
    private final Runnable refreshNotification = new Runnable() {
        @Override public void run() {
            if (running) updateNotification();
            main.postDelayed(this, 30000);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "BeltStock shop server", NotificationManager.IMPORTANCE_LOW));
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(12, notification("Starting the shop server..."));
        if (!running && !starting) {
            starting = true;
            new Thread(this::startServer, "beltstock-listener").start();
        }
        return START_STICKY;
    }

    private void startServer() {
        try {
            store = new AndroidShopStore(this);
            listener = new ServerSocket(AndroidShopStore.PORT, 32, InetAddress.getByName("0.0.0.0"));
            running = true;
            updateNotification();
            main.post(refreshNotification);
            while (running) {
                Socket socket = listener.accept();
                socket.setSoTimeout(20000);
                clients.execute(() -> handle(socket));
            }
        } catch (Exception error) {
            android.util.Log.e("BeltStock", "Phone shop server failed", error);
            updateNotification("Shop server could not start. Check the phone.");
            stopSelf();
        } finally {
            starting = false;
        }
    }

    private void handle(Socket socket) {
        try (Socket client = socket) {
            InetAddress peer = client.getInetAddress();
            if (!loopback(peer) && !tailnet(peer)) {
                respond(client, 403, "application/json", jsonError("Use BeltStock on the private Tailscale network."));
                return;
            }
            BufferedInputStream input = new BufferedInputStream(client.getInputStream());
            String request = line(input, 8192);
            if (request == null) return;
            String[] parts = request.split(" ", 3);
            if (parts.length != 3 || !parts[2].startsWith("HTTP/1.")) {
                respond(client, 400, "application/json", jsonError("Invalid HTTP request."));
                return;
            }
            String method = parts[0], path = parts[1];
            String host = null, origin = null, type = null, length = null;
            int headerBytes = request.length();
            String header;
            while ((header = line(input, 8192)) != null && !header.isEmpty()) {
                headerBytes += header.length();
                if (headerBytes > 32768 || header.indexOf(':') <= 0) {
                    respond(client, 400, "application/json", jsonError("Invalid request headers."));
                    return;
                }
                String name = header.substring(0, header.indexOf(':')).trim().toLowerCase(Locale.ROOT);
                String value = header.substring(header.indexOf(':') + 1).trim();
                if ("host".equals(name)) host = value;
                if ("origin".equals(name)) origin = value;
                if ("content-type".equals(name)) type = value;
                if ("content-length".equals(name)) length = value;
                if ("transfer-encoding".equals(name)) {
                    respond(client, 411, "application/json", jsonError("Content-Length is required."));
                    return;
                }
            }
            if (host == null || !hostAllowed(host, peer)) {
                respond(client, 403, "application/json", jsonError("Use the phone's private Tailscale address."));
                return;
            }
            boolean remote = !loopback(peer);
            if ("GET".equals(method) && ("/".equals(path) || "/index.html".equals(path))) {
                byte[] page;
                try (InputStream asset = getAssets().open("index.html")) { page = readAll(asset); }
                respond(client, 200, "text/html; charset=utf-8", page);
                return;
            }
            if ("GET".equals(method) && "/connection".equals(path)) {
                String address = tailnetUrl();
                JSONObject result = new JSONObject().put("url", address).put("note",
                    address == null ? "Connect Tailscale on this phone. Wait for its private 100.x address." : "Phone shop is ready. Share this private link.");
                respond(client, 200, "application/json", result.toString().getBytes(StandardCharsets.UTF_8));
                return;
            }
            if (!"POST".equals(method) || !"/sync".equals(path)) {
                respond(client, 404, "application/json", jsonError("Not found."));
                return;
            }
            if (!"application/json".equalsIgnoreCase(type)) {
                respond(client, 400, "application/json", jsonError("Expected JSON."));
                return;
            }
            if (origin == null || !origin.equals("http://" + host)) {
                respond(client, 403, "application/json", jsonError("Invalid request origin."));
                return;
            }
            int bytes;
            try { bytes = Integer.parseInt(length); }
            catch (RuntimeException error) {
                respond(client, 411, "application/json", jsonError("Content-Length is required."));
                return;
            }
            if (bytes < 0 || bytes > MAX_BODY) {
                respond(client, 413, "application/json", jsonError("Sync request exceeds 32 MB."));
                return;
            }
            byte[] body = readExactly(input, bytes);
            String text = new String(body, StandardCharsets.UTF_8);
            try {
                JSONObject result = store.sync(new JSONObject(text), remote);
                respond(client, 200, "application/json", result.toString().getBytes(StandardCharsets.UTF_8));
            } catch (AndroidShopStore.HttpError error) {
                respond(client, error.status, "application/json", jsonError(error.getMessage()));
            } catch (Exception error) {
                android.util.Log.e("BeltStock", "Phone sync failed", error);
                respond(client, 500, "application/json", jsonError("Phone shop error. Keep changes queued and check the phone."));
            }
        } catch (Exception error) {
            android.util.Log.w("BeltStock", "Phone client disconnected", error);
        }
    }

    private static String line(BufferedInputStream input, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int value;
        while ((value = input.read()) != -1) {
            if (value == '\n') break;
            if (value != '\r') bytes.write(value);
            if (bytes.size() > limit) throw new IOException("HTTP line too long.");
        }
        if (value == -1 && bytes.size() == 0) return null;
        return bytes.toString(StandardCharsets.ISO_8859_1.name());
    }

    private static byte[] readExactly(BufferedInputStream input, int size) throws IOException {
        byte[] body = new byte[size];
        int offset = 0;
        while (offset < size) {
            int read = input.read(body, offset, size - offset);
            if (read < 0) throw new IOException("Request body ended early.");
            offset += read;
        }
        return body;
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) != -1) bytes.write(buffer, 0, read);
        return bytes.toByteArray();
    }

    private static byte[] jsonError(String error) {
        try { return new JSONObject().put("error", error).toString().getBytes(StandardCharsets.UTF_8); }
        catch (Exception impossible) { throw new IllegalStateException(impossible); }
    }

    private static void respond(Socket socket, int status, String contentType, byte[] body) throws IOException {
        String text = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 403 ? "Forbidden"
            : status == 409 ? "Conflict"
            : status == 411 ? "Length Required" : status == 404 ? "Not Found" : status == 413 ? "Payload Too Large" : "Internal Server Error";
        String headers = "HTTP/1.1 " + status + " " + text + "\r\nContent-Type: " + contentType
            + "\r\nContent-Length: " + body.length + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff"
            + "\r\nConnection: close\r\n\r\n";
        if (contentType.startsWith("text/html")) {
            headers = headers.replace("\r\nConnection:", "\r\nContent-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
                + "\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer\r\nConnection:");
        }
        BufferedOutputStream output = new BufferedOutputStream(socket.getOutputStream());
        output.write(headers.getBytes(StandardCharsets.US_ASCII));
        output.write(body);
        output.flush();
    }

    private static boolean hostAllowed(String host, InetAddress peer) {
        if (loopback(peer)) return ("127.0.0.1:" + AndroidShopStore.PORT).equals(host);
        if (!tailnet(peer)) return false;
        String normalized = host.toLowerCase(Locale.ROOT);
        if (!normalized.endsWith(":" + AndroidShopStore.PORT)) return false;
        String authority = normalized.substring(0, normalized.lastIndexOf(':'));
        if (authority.startsWith("[") && authority.endsWith("]")) authority = authority.substring(1, authority.length() - 1);
        try { return tailnet(InetAddress.getByName(authority)); }
        catch (Exception error) { return false; }
    }

    private static boolean loopback(InetAddress address) { return address.isLoopbackAddress(); }

    private static boolean tailnet(InetAddress address) {
        byte[] bytes = address.getAddress();
        if (bytes.length == 4) {
            int first = bytes[0] & 255, second = bytes[1] & 255;
            return first == 100 && second >= 64 && second <= 127;
        }
        return bytes.length == 16 && (bytes[0] & 255) == 0xfd && (bytes[1] & 255) == 0x7a
            && (bytes[2] & 255) == 0x11 && (bytes[3] & 255) == 0x5c && (bytes[4] & 255) == 0xa1 && (bytes[5] & 255) == 0xe0;
    }

    private String tailnetUrl() {
        for (String address : tailnetAddresses()) return "http://" + address + ":" + AndroidShopStore.PORT + "/";
        return null;
    }

    private List<String> tailnetAddresses() {
        List<String> result = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                Enumeration<InetAddress> addresses = network.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (tailnet(address) && !address.isLoopbackAddress()) {
                        String value = address.getHostAddress();
                        if (address instanceof Inet6Address) value = "[" + value.split("%", 2)[0] + "]";
                        result.add(value);
                    }
                }
            }
        } catch (SocketException error) {
            android.util.Log.e("BeltStock", "Cannot enumerate Tailscale addresses", error);
        }
        return result;
    }

    private Notification notification(String message) {
        Intent launch = new Intent(this, MainActivity.class);
        PendingIntent open = PendingIntent.getActivity(this, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return builder.setSmallIcon(android.R.drawable.stat_sys_upload_done).setContentTitle("BeltStock shop")
            .setContentText(message).setContentIntent(open).setOngoing(true).build();
    }

    private void updateNotification() {
        String address = tailnetUrl();
        updateNotification(address == null ? "Waiting for Tailscale. Keep the phone awake and charged."
            : "Ready for private devices at " + address);
    }

    private void updateNotification(String text) {
        getSystemService(NotificationManager.class).notify(12, notification(text));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        running = false;
        main.removeCallbacks(refreshNotification);
        try { if (listener != null) listener.close(); } catch (IOException ignored) { }
        clients.shutdownNow();
        if (store != null) store.close();
        super.onDestroy();
    }
}
