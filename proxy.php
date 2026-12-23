<?php
/**
 * Countersign: Anthropic API proxy (PHP)
 * ----------------------------------------
 * Drop this file in the SAME directory as the Countersign HTML (e.g. public_html/rfp/).
 * The app's "Team proxy" provider posts Anthropic-format requests here;
 * this script attaches the API key server-side and forwards them. Users never see the key.
 *
 * Setup:
 *   1. Set the key: EITHER export ANTHROPIC_API_KEY in your hosting panel,
 *      OR paste it into $API_KEY below (then keep this file out of git!).
 *   2. Set $TEAM_TOKEN (or COUNTERSIGN_TOKEN) to a shared passphrase; team members enter
 *      it in the app's Settings so random visitors can't spend your credits. Or give each
 *      person their own in $TEAM_TOKENS (or COUNTERSIGN_TOKENS), "ana:TOKEN,ben:TOKEN", so
 *      one can be taken away without changing the rest. Without a token the proxy refuses
 *      every request unless ALLOW_NO_TOKEN=1 is set, because a file in public_html is
 *      reachable by anyone who finds the URL.
 *   3. In the app: Settings, "Team proxy", URL: proxy.php
 */

// ---------------- configuration ----------------
$API_KEY        = getenv('ANTHROPIC_API_KEY') ?: 'sk-ant-REPLACE_ME';
$TEAM_TOKEN     = getenv('COUNTERSIGN_TOKEN') ?: '';       // one passphrase for everyone
$TEAM_TOKENS    = getenv('COUNTERSIGN_TOKENS') ?: '';      // or one per person: 'ana:TOKEN,ben:TOKEN' (12 characters or more each)
// Serve without a team token. Anyone who can reach this URL can then spend your API key,
// so only for a directory that is already access-controlled (.htaccess, VPN, intranet).
$ALLOW_NO_TOKEN = getenv('ALLOW_NO_TOKEN') === '1';
$ALLOWED_MODELS = ['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001'];
$DEFAULT_MODEL  = 'claude-sonnet-5-5';
// Hard ceiling regardless of what the client asks for. Must stay above what the app
// requests on its largest call (question extraction returns a long JSON array, and thinking
// tokens count against the cap); a 1024 ceiling silently truncated that JSON mid-array.
$MAX_TOKENS_CAP = 16384;
$MAX_BODY_BYTES = 400000;    // ~400 KB, plenty for prompt + retrieved context
// Requests a minute for each caller (a person's token, or an address on the shared one).
// 0 turns the limit off.
$RATE_LIMIT     = ctype_digit((string)getenv('RATE_LIMIT')) ? (int)getenv('RATE_LIMIT') : 120;
// ------------------------------------------------

$ALLOW_ORIGIN = getenv('ALLOW_ORIGIN') ?: '*';   // tighten to your site's origin in production

// curl is allowed 120s below; without this PHP's own 30s limit kills the request first
// and the client gets a truncated, non-JSON response instead of the answer.
if (function_exists('set_time_limit')) @set_time_limit(180);

header('Content-Type: application/json');
header('X-Content-Type-Options: nosniff');
header('Access-Control-Allow-Origin: ' . $ALLOW_ORIGIN);
header('Access-Control-Expose-Headers: Retry-After');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {   // CORS preflight
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, X-Team-Token');
    header('Access-Control-Max-Age: 86400');
    http_response_code(204);
    exit;
}

function fail(int $code, string $msg): void {
    http_response_code($code);
    echo json_encode(['error' => ['type' => 'proxy_error', 'message' => $msg]]);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only');
if (strpos($API_KEY, 'REPLACE_ME') !== false) fail(500, 'Server not configured: set ANTHROPIC_API_KEY');

// name => sha256 of the token. A malformed entry stops the proxy: guessing what it meant
// could open more than was intended.
$callers = $TEAM_TOKEN === '' ? [] : ['team' => hash('sha256', $TEAM_TOKEN)];
foreach (preg_split('/[,\s]+/', $TEAM_TOKENS, -1, PREG_SPLIT_NO_EMPTY) as $entry) {
    // name:token, or name:token:read as engine.js writes it (this proxy has nothing to change)
    if (!preg_match('/^([\w.@-]{1,60}):([^:]{12,})(?::read)?$/', $entry, $m) || isset($callers[$m[1]]))
        fail(500, 'Server not configured: each COUNTERSIGN_TOKENS entry must be name:token, with a token of 12 characters or more and each name used once');
    $callers[$m[1]] = hash('sha256', $m[2]);
}
if (!$callers && !$ALLOW_NO_TOKEN)
    fail(500, 'Server not configured: set COUNTERSIGN_TOKEN (or ALLOW_NO_TOKEN=1 behind your own access control)');
$caller = 'address ' . ($_SERVER['REMOTE_ADDR'] ?? '?');
if ($callers) {
    // hash_equals() returns early when the lengths differ; hashing both sides first makes
    // the compare constant-time in the token's length too, as proxy.js and engine.js do.
    $sent = hash('sha256', (string)($_SERVER['HTTP_X_TEAM_TOKEN'] ?? ''));
    $who = null;
    foreach ($callers as $name => $known) if (hash_equals($known, $sent)) $who = (string)$name;
    if ($who === null) { usleep(500000); fail(401, 'Missing or wrong team token'); }
    if ($who !== 'team') $caller = $who;
}
// A cross-site page can POST text/plain without a CORS preflight; requiring JSON forces one.
if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0)
    fail(415, 'Send the body as Content-Type: application/json');

$raw = file_get_contents('php://input', false, null, 0, $MAX_BODY_BYTES + 1);
if ($raw === false || strlen($raw) === 0) fail(400, 'Empty body');
if (strlen($raw) > $MAX_BODY_BYTES)       fail(413, 'Request too large');

$body = json_decode($raw, true);
if (!is_array($body) || !isset($body['messages']) || !is_array($body['messages'])
    || count($body['messages']) === 0 || array_keys($body['messages']) !== range(0, count($body['messages']) - 1))
    fail(400, 'Body must be Anthropic /v1/messages JSON');
foreach ($body['messages'] as $m) {
    // a message is a JSON object: a non-empty array with string keys (a list or {} is not)
    if (!is_array($m) || count($m) === 0 || array_keys($m) === range(0, count($m) - 1))
        fail(400, 'Body must be Anthropic /v1/messages JSON');
}

/* A bucket holds up to $RATE_LIMIT requests and refills at that many a minute. PHP keeps
   nothing between requests, so the buckets live in one locked file in the temp directory.
   If that file cannot be opened the request is refused: a limit that quietly stops working
   is a bill. */
if ($RATE_LIMIT > 0) {
    $file = sys_get_temp_dir() . '/countersign-rate-' . substr(hash('sha256', __FILE__), 0, 16) . '.json';
    $fh = @fopen($file, 'c+');
    if (!$fh || !flock($fh, LOCK_EX)) fail(500, 'Server not configured: the rate limit needs a writable temp directory (RATE_LIMIT=0 turns it off)');
    $now = microtime(true);
    $buckets = json_decode((string)stream_get_contents($fh), true);
    $buckets = is_array($buckets) ? array_filter($buckets, function ($b) use ($now) { return is_array($b) && isset($b[0], $b[1]) && $now - $b[1] < 60; }) : [];
    $key = hash('sha256', $caller);          // no names or addresses on disk
    list($left, $at) = $buckets[$key] ?? [$RATE_LIMIT, $now];
    $left = min($RATE_LIMIT, $left + ($now - $at) / 60 * $RATE_LIMIT);
    $wait = $left >= 1 ? 0 : max(1, (int)ceil((1 - $left) / $RATE_LIMIT * 60));
    $buckets[$key] = [$wait ? $left : $left - 1, $now];
    ftruncate($fh, 0); rewind($fh); fwrite($fh, json_encode($buckets)); fflush($fh);
    flock($fh, LOCK_UN); fclose($fh);
    if ($wait) { header('Retry-After: ' . $wait); fail(429, "Rate limit of $RATE_LIMIT requests a minute reached. Try again in $wait s"); }
}

// Enforce server-side limits: model allowlist + token cap. Strip anything else exotic.
$model = in_array($body['model'] ?? '', $ALLOWED_MODELS, true) ? $body['model'] : $DEFAULT_MODEL;
// Match proxy.js: a missing/zero/non-numeric max_tokens falls back to the cap rather
// than being forwarded as 0, which the API rejects.
$askedTokens = (int)($body['max_tokens'] ?? 0);
if ($askedTokens < 1) $askedTokens = $MAX_TOKENS_CAP;
$payload = [
    'model'      => $model,
    'max_tokens' => min($askedTokens, $MAX_TOKENS_CAP),
    'messages'   => $body['messages'],
];
if (isset($body['system']) && is_string($body['system'])) $payload['system'] = $body['system'];

$ch = curl_init('https://api.anthropic.com/v1/messages');
curl_setopt_array($ch, [
    CURLOPT_POST           => true,
    CURLOPT_POSTFIELDS     => json_encode($payload),
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 120,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_HTTPHEADER     => [
        'Content-Type: application/json',
        'x-api-key: ' . $API_KEY,
        'anthropic-version: 2023-06-01',
    ],
]);
$response = curl_exec($ch);
if ($response === false) {
    $err = curl_error($ch);
    curl_close($ch);
    fail(502, 'Upstream request failed: ' . $err);
}
$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

http_response_code($status);
echo $response;
