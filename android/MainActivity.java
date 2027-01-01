package com.beltstock.inventory;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Collections;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class MainActivity extends Activity {
    private static final Pattern SHOP = Pattern.compile(
        "https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.){2}ts\\.net(?::([1-9]\\d{0,4}))?/?");
    private static final Pattern PHONE_SHOP = Pattern.compile("http://100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}:4891/?");
    private static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    private static final int PICK = 1, SAVE = 2, NOTIFICATIONS = 3;
    private WebView web;
    private AlertDialog setup;
    private ValueCallback<Uri[]> picker;
    private byte[] export;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);
        if (Build.VERSION.SDK_INT >= 35) {
            web.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets edges = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return insets;
            });
        }
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, new String[] { XLSX, "text/csv", "text/plain", "application/vnd.ms-excel" });
                try {
                    startActivityForResult(pick, PICK);
                } catch (ActivityNotFoundException error) {
                    picker.onReceiveValue(null);
                    picker = null;
                    notice("No document picker available.");
                }
                return true;
            }
        });
        web.addJavascriptInterface(new ShopActions(), "BeltStockAndroid");
        web.addJavascriptInterface(new HostActions(), "BeltStockAndroidHost");
        String saved = getPreferences(MODE_PRIVATE).getString("shop", null);
        String mode = getPreferences(MODE_PRIVATE).getString("mode", saved == null ? null : "client");
        String suggested = link(getIntent());
        if ("host".equals(mode)) requestHost();
        else if ("client".equals(mode) && saved != null) openShop(saved);
        else if (suggested != null) connect(suggested);
        else chooseMode();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
    }

    private void back() {
        web.evaluateJavascript("Boolean(document.querySelector('dialog[open]'))", open -> {
            if ("true".equals(open)) web.evaluateJavascript("document.querySelector('dialog[open]').close()", null);
            else moveTaskToBack(true);
        });
    }

    @Override public void onBackPressed() { back(); }

    private String link(Intent intent) {
        Uri uri = intent.getData();
        if (uri == null || !"beltstock".equals(uri.getScheme()) || !"connect".equals(uri.getHost())) return null;
        return uri.getQueryParameter("url");
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = link(intent);
        if (url != null && !getPreferences(MODE_PRIVATE).contains("shop")) connect(url);
    }

    private void connect(String suggested) {
        if (setup != null) {
            setup.setOnDismissListener(null);
            setup.dismiss();
        }
        EditText field = new EditText(this);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint("https://shop.name.ts.net:8443/ or http://100.x.x.x:4891/");
        field.setText(suggested);
        setup = new AlertDialog.Builder(this).setTitle("Connect BeltStock")
            .setMessage("Connect Tailscale first. Paste the shop link shared by the Windows PC or hosting phone. Phone-host links use the private 100.x address.")
            .setView(field).setPositiveButton("Connect", null).setNeutralButton("Host this phone", null)
            .setNegativeButton("Cancel", null).create();
        setup.setOnDismissListener(dialog -> {
            if (!getPreferences(MODE_PRIVATE).contains("shop")
                && !"host".equals(getPreferences(MODE_PRIVATE).getString("mode", ""))) finish();
        });
        setup.show();
        setup.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(view -> {
            setup.setOnDismissListener(null);
            setup.dismiss();
            requestHost();
        });
        setup.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String input = field.getText().toString().trim().toLowerCase(Locale.ROOT);
            Matcher match = SHOP.matcher(input);
            boolean phone = phoneLink(input);
            if ((!match.matches() || (match.group(1) != null && Integer.parseInt(match.group(1)) > 65535)) && !phone) {
                field.setError("Use the private HTTPS .ts.net link or the phone's http://100.x.x.x:4891 address.");
                return;
            }
            String base = input.replaceFirst("/$", "").replaceFirst(":443$", "") + "/";
            if ("host".equals(getPreferences(MODE_PRIVATE).getString("mode", ""))) {
                stopService(new Intent(this, AndroidShopService.class).setAction(AndroidShopService.STOP));
            }
            getPreferences(MODE_PRIVATE).edit().putString("shop", base).apply();
            getPreferences(MODE_PRIVATE).edit().putString("mode", "client").apply();
            setup.dismiss();
            openShop(base);
        });
    }

    private static boolean phoneLink(String input) {
        Matcher match = PHONE_SHOP.matcher(input);
        if (!match.matches()) return false;
        String[] parts = input.replace("http://", "").replace(":4891", "").replace("/", "").split("\\.");
        try {
            return Integer.parseInt(parts[2]) <= 255 && Integer.parseInt(parts[3]) <= 255;
        } catch (RuntimeException error) {
            return false;
        }
    }

    private void chooseMode() {
        new AlertDialog.Builder(this).setTitle("Set up BeltStock")
            .setMessage("Choose the always-on shop device. Tailscale is required to share a phone-hosted shop.")
            .setPositiveButton("Host on this phone", (dialog, which) -> requestHost())
            .setNeutralButton("Connect to a shop", (dialog, which) -> connect(null))
            .setNegativeButton("Cancel", (dialog, which) -> finish()).show();
    }

    private void requestHost() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
            != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
            return;
        }
        startShopHost();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != NOTIFICATIONS) return;
        if (results.length > 0 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) {
            startShopHost();
            return;
        }
        new AlertDialog.Builder(this).setTitle("Notifications are off")
            .setMessage("The phone can host without notification access, but Android may hide the ongoing shop status. Allow notifications in Settings for easier monitoring.")
            .setPositiveButton("Host anyway", (dialog, which) -> startShopHost())
            .setNegativeButton("Cancel", null).show();
    }

    private void startShopHost() {
        getPreferences(MODE_PRIVATE).edit().putString("mode", "host").remove("shop").apply();
        Intent service = new Intent(this, AndroidShopService.class).setAction(AndroidShopService.START);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(service);
        else startService(service);
        openShop("http://127.0.0.1:4891/");
    }

    public final class HostActions {
        @JavascriptInterface public boolean active() {
            return "host".equals(getPreferences(MODE_PRIVATE).getString("mode", ""));
        }

        @JavascriptInterface public void stop() {
            runOnUiThread(() -> {
                getPreferences(MODE_PRIVATE).edit().remove("mode").remove("shop").apply();
                stopService(new Intent(MainActivity.this, AndroidShopService.class).setAction(AndroidShopService.STOP));
                finish();
            });
        }
    }

    // Only the packaged UI runs with the native bridge. The selected shop supplies data, never scripts.
    private void openShop(String base) {
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !base.equals(req.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                String url = req.getUrl().toString();
                if (req.isForMainFrame() && base.equals(url) && "GET".equals(req.getMethod())) {
                    try {
                        String policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";
                        return new WebResourceResponse("text/html", "utf-8", 200, "OK",
                            Collections.singletonMap("Content-Security-Policy", policy), getAssets().open("index.html"));
                    } catch (IOException error) {
                        notice("Cannot load BeltStock. Reinstall the APK.");
                    }
                }
                if (!req.isForMainFrame() && (base + "sync").equals(url) && "POST".equals(req.getMethod())) return null;
                return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
            }
        });
        web.loadUrl(base);
    }

    private void notice(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    public final class ShopActions {
        @JavascriptInterface public void connect() {
            runOnUiThread(() -> MainActivity.this.connect(getPreferences(MODE_PRIVATE).getString("shop", "")));
        }

        @JavascriptInterface public void copy(String text) {
            runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("BeltStock", text)));
        }

        @JavascriptInterface public void download(String name, String encoded) {
            if (!name.matches("BeltStock(?:-Order|-Counts|-Log)?-\\d{4}-\\d{2}-\\d{2}\\.(xlsx|csv|json|jsonl)")) {
                notice("Unexpected export type.");
                return;
            }
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            runOnUiThread(() -> {
                if (export != null) { notice("Finish the current export first."); return; }
                export = bytes;
                String type = name.endsWith(".xlsx") ? XLSX : name.endsWith(".csv") ? "text/csv"
                    : name.endsWith(".json") ? "application/json" : "application/x-ndjson";
                Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type).putExtra(Intent.EXTRA_TITLE, name);
                try {
                    startActivityForResult(save, SAVE);
                } catch (ActivityNotFoundException error) {
                    export = null;
                    notice("No document picker available.");
                }
            });
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri target = result == RESULT_OK && data != null ? data.getData() : null;
        if (target != null && !"content".equals(target.getScheme())) {
            notice("Choose a file in the Android document picker.");
            target = null;
        }
        if (request == PICK && picker != null) {
            picker.onReceiveValue(target == null ? null : new Uri[] { target });
            picker = null;
        } else if (request == SAVE) {
            byte[] bytes = export;
            export = null;
            if (target == null) return;
            if (bytes == null) { notice("Export was interrupted. Try again."); return; }
            Uri document = target;
            new Thread(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(document)) {
                    if (out == null) throw new IOException("Cannot open the selected document.");
                    out.write(bytes);
                } catch (IOException | SecurityException error) {
                    notice("Export failed. Check storage and permissions.");
                    return;
                }
                notice("File saved.");
            }).start();
        }
    }
}
