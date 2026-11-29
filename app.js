/*
  TRACELET keychain firmware (ESP32-Only Wi-Fi Edition)
  Board : ESP32 WROOM-32 DevKit
  What it does:
  - Connects to WiFi and patches lat / lng / sos / updatedAt to Firebase Realtime Database.
  - HOLD the SOS button (BOOT / GPIO0) for 1.5s -> triggers SOS on the web dashboard,
    which automatically dispatches an email push notification to registered guardians.
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ===================== 1) YOUR SETTINGS =====================
const char* WIFI_SSID = "XPN-731DBF_plus";
const char* WIFI_PASS = "1234567890";

const char* DB_URL    = "https://tracelet-874dc-default-rtdb.asia-southeast1.firebasedatabase.app";
const char* DEVICE_ID = "tracelet-95d572afc1586d6bfa06e74c4ca0ecad";

// Set true if you attach a transistor + 1027 vibration motor on GPIO26
const bool ENABLE_MOTOR = false;

// Default starting coordinates (Makati / Manila)
const double DEFAULT_LAT = 14.5547;
const double DEFAULT_LNG = 121.0244;

// ===================== 2) PINS =====================
const int PIN_SOS_BUTTON = 0;    // BOOT button on the dev board (active LOW)
const int PIN_BUZZER     = 25;
const int PIN_MOTOR      = 26;   // Through transistor base resistor
const int PIN_LED        = 2;    // On-board LED: on = WiFi connected

// ===================== 3) TIMING =====================
const unsigned long HOLD_TO_TRIGGER_MS = 1500;
const unsigned long REPORT_IDLE_MS     = 10000;
const unsigned long REPORT_SOS_MS      = 5000;
const unsigned long SOS_POLL_MS        = 3000;
const unsigned long WIFI_RETRY_MS      = 10000;

// ===================== STATE =====================
bool sosActive = false;
double lat = DEFAULT_LAT;
double lng = DEFAULT_LNG;

unsigned long lastReport  = 0;
unsigned long lastPoll    = 0;
unsigned long lastWifiTry = 0;

bool btnWasDown = false;
bool btnHandled = false;
unsigned long btnDownAt = 0;

// ===================== HELPERS =====================
void beep(unsigned int ms) {
  digitalWrite(PIN_BUZZER, HIGH);
  delay(ms);
  digitalWrite(PIN_BUZZER, LOW);
}

String dbUrl(const String& sub = "") {
  return String(DB_URL) + "/devices/" + DEVICE_ID + sub + ".json";
}

// ===================== WIFI =====================
void connectWifi(unsigned long timeoutMs) {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting to WiFi");
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < timeoutMs) {
    delay(300);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("\nWiFi OK, IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWiFi not connected yet (will keep retrying)");
  }
}

void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(PIN_LED, HIGH);
    return;
  }
  digitalWrite(PIN_LED, LOW);
  if (millis() - lastWifiTry < WIFI_RETRY_MS) return;
  lastWifiTry = millis();
  Serial.println("WiFi lost, reconnecting...");
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASS);
}

// ===================== FIREBASE (REST) =====================
bool sendStatus() {
  if (WiFi.status() != WL_CONNECTED) return false;

  String body = String("{\"sos\":") + (sosActive ? "true" : "false") +
                ",\"lat\":" + String(lat, 6) +
                ",\"lng\":" + String(lng, 6) +
                ",\"updatedAt\":{\".sv\":\"timestamp\"}}";

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, dbUrl())) return false;
  http.addHeader("Content-Type", "application/json");
  int code = http.PATCH(body);
  http.end();

  Serial.printf("Firebase PATCH -> HTTP %d  %s\n", code, body.c_str());
  return code == 200;
}

void pollSosFlag() {
  lastPoll = millis();
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, dbUrl("/sos"))) return;
  int code = http.GET();
  if (code == 200) {
    String payload = http.getString();
    payload.trim();
    if (payload == "false" && sosActive) {
      Serial.println("SOS cancelled from the website");
      sosActive = false;
    }
  }
  http.end();
}

// ===================== SOS =====================
void startSos() {
  Serial.println("*** SOS STARTED ***");
  sosActive = true;
  beep(150);
  sendStatus();
  lastReport = millis();
  lastPoll = millis();
}

void cancelSos() {
  Serial.println("SOS cancelled on the keychain");
  sosActive = false;
  digitalWrite(PIN_BUZZER, LOW);
  digitalWrite(PIN_MOTOR, LOW);
  sendStatus();
  lastReport = millis();
}

void updateAlarm() {
  if (!sosActive) {
    digitalWrite(PIN_BUZZER, LOW);
    digitalWrite(PIN_MOTOR, LOW);
    return;
  }
  bool on = ((millis() / 250) % 2) == 0;
  digitalWrite(PIN_BUZZER, on ? HIGH : LOW);
  digitalWrite(PIN_MOTOR, (ENABLE_MOTOR && on) ? HIGH : LOW);
}

void handleButton() {
  bool down = (digitalRead(PIN_SOS_BUTTON) == LOW);
  unsigned long now = millis();

  if (down && !btnWasDown) {
    btnDownAt = now;
    btnHandled = false;
  }
  if (down && !btnHandled && now - btnDownAt >= HOLD_TO_TRIGGER_MS) {
    btnHandled = true;
    if (sosActive) cancelSos(); else startSos();
  }
  btnWasDown = down;
}

// ===================== MAIN =====================
void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\nTRACELET ESP32-Only starting...");

  pinMode(PIN_SOS_BUTTON, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_MOTOR, OUTPUT);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  digitalWrite(PIN_MOTOR, LOW);
  digitalWrite(PIN_LED, LOW);

  connectWifi(20000);
  beep(100);
}

void loop() {
  ensureWifi();
  handleButton();
  updateAlarm();

  unsigned long now = millis();

  if (now - lastReport >= (sosActive ? REPORT_SOS_MS : REPORT_IDLE_MS)) {
    lastReport = now;
    if (sosActive) pollSosFlag();
    sendStatus();
  }

  if (sosActive && now - lastPoll >= SOS_POLL_MS) {
    pollSosFlag();
  }
}
