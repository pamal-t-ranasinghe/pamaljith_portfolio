---
title: Rate limiting, idempotency and logging
description: The small reliability details that decide whether an API survives real traffic - rate limits, safe retries with idempotency keys, request IDs and useful logs.
date: 2026-11-26
---

An API that works on your laptop meets a different world in production. Clients retry when a connection drops. A mobile app sends the same "pay" request twice because the user tapped twice. Someone hammers the login route. And when something goes wrong at 2 a.m., you need to find the one failing request among thousands.

This final part adds four small pieces that handle exactly those situations: rate limiting, idempotency keys, request IDs and structured logging. It continues from [part 5](../05-queues-jobs-and-email-verification/index.html).

## Rate limiting

A rate limit says "this client may make N requests per minute". It protects you from accidents (a buggy client in an endless loop) and from attacks (password guessing). Define named limiters in the service provider:

```php app/Providers/AppServiceProvider.php
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

public function boot(): void
{
    // General limit: per user when logged in, otherwise per IP address.
    RateLimiter::for('api', function (Request $request) {
        return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
    });

    // Strict limit for login: per email and IP, so one attacker cannot try
    // thousands of passwords against one account.
    RateLimiter::for('login', function (Request $request) {
        return Limit::perMinute(5)->by(strtolower((string) $request->input('email')).'|'.$request->ip());
    });
}
```

Apply them. The general limiter goes on the whole API group, and the login limiter on the login route:

```php bootstrap/app.php
->withMiddleware(function (Middleware $middleware) {
    $middleware->throttleApi();   // applies the "api" limiter to every API route
})
```

```php routes/api.php
Route::post('login', [AuthController::class, 'login'])->middleware('throttle:login');
```

When a client goes over the limit, Laravel returns `429 Too Many Requests` with a `Retry-After` header. Well-behaved clients use that header to wait.

> **Behind a proxy or load balancer?** Configure trusted proxies, or every request appears to come from the proxy's IP and all your users share one limit.

## Idempotency keys: safe retries

Here is the problem. A client sends `POST /payments`. The server charges the card, but the response is lost on a bad network. The client cannot know whether it worked, so it retries, and the customer is charged twice.

The fix is an **idempotency key**. The client generates a unique value for each real-world action and sends it in a header. The server remembers the response for that key, and if the same key arrives again, it returns the stored response instead of doing the work again.

```php app/Http/Middleware/EnsureIdempotency.php
namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Symfony\Component\HttpFoundation\Response;

class EnsureIdempotency
{
    public function handle(Request $request, Closure $next): Response
    {
        $key = $request->header('Idempotency-Key');

        if (! $key || ! $request->isMethod('POST')) {
            return $next($request);
        }

        if (strlen($key) > 100) {
            return response()->json(['message' => 'Idempotency-Key is too long.'], 422);
        }

        // Scope the key to the user and the endpoint so keys cannot collide.
        $cacheKey = 'idem:'.($request->user()?->id ?? 'guest').':'.sha1($request->path().'|'.$key);
        $fingerprint = sha1($request->getContent());

        if ($stored = Cache::get($cacheKey)) {
            if ($stored['fingerprint'] !== $fingerprint) {
                return response()->json(['message' => 'This Idempotency-Key was already used with a different request.'], 422);
            }

            return response($stored['body'], $stored['status'], ['Content-Type' => $stored['type'], 'Idempotent-Replayed' => 'true']);
        }

        // Stop two identical requests that arrive at the same moment.
        $lock = Cache::lock($cacheKey.':lock', 10);

        if (! $lock->get()) {
            return response()->json(['message' => 'A request with this key is still being processed.'], 409);
        }

        try {
            $response = $next($request);

            if ($response->getStatusCode() < 500) {
                Cache::put($cacheKey, [
                    'fingerprint' => $fingerprint,
                    'status' => $response->getStatusCode(),
                    'body' => $response->getContent(),
                    'type' => $response->headers->get('Content-Type', 'application/json'),
                ], now()->addDay());
            }

            return $response;
        } finally {
            $lock->release();
        }
    }
}
```

Read it in three parts:

1. **Replay.** If the key was seen, return the saved response with a `Idempotent-Replayed: true` header. No work is repeated.
2. **Mismatch.** If the same key comes with a different body, that is a client bug, so reject it instead of returning an unrelated response.
3. **Lock.** If two identical requests arrive at the same instant, only one runs and the other gets `409`.

Server errors (`5xx`) are not stored, so a retry after a real failure can run again.

Register it under a short name and use it only where repeating an action is dangerous, such as payments or enrolment:

```php bootstrap/app.php
$middleware->alias(['idempotent' => \App\Http\Middleware\EnsureIdempotency::class]);
```

```php routes/api.php
Route::post('courses/{course}/enrol', EnrolController::class)->middleware('idempotent');
```

The cache store you use must support locks (the database, Redis and file stores do).

## Request IDs

When a user reports "it failed at 14:03", you need to find that one request. Give every request a unique ID, put it in every log line, and send it back in a response header so the user, the front end and your logs all share one reference.

```php app/Http/Middleware/AssignRequestId.php
namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

class AssignRequestId
{
    public function handle(Request $request, Closure $next): Response
    {
        $incoming = $request->header('X-Request-Id');

        // Accept an ID from a gateway only if it is a real UUID, so clients
        // cannot inject arbitrary text into your logs.
        $id = ($incoming && Str::isUuid($incoming)) ? $incoming : (string) Str::uuid();

        $request->headers->set('X-Request-Id', $id);
        Log::withContext(['request_id' => $id]);

        $response = $next($request);
        $response->headers->set('X-Request-Id', $id);

        return $response;
    }
}
```

Run it first on every API request:

```php bootstrap/app.php
$middleware->api(prepend: [\App\Http\Middleware\AssignRequestId::class]);
```

`Log::withContext` attaches the ID to **every** log line written during the request, including ones from deep inside services and jobs dispatched from it. You never pass the ID around by hand.

## Logging that helps

Plain text lines like "something went wrong" do not help at 2 a.m. Log events with structured data you can search:

```php app/Services/CourseService.php
use Illuminate\Support\Facades\Log;

Log::info('course.published', [
    'course_id' => $course->id,
    'owner_id' => $course->user_id,
]);
```

A few habits make logs useful rather than noisy:

- Use a stable event name (`course.published`) and put the details in the context array. It is easy to search and count.
- Use levels honestly: `info` for normal events, `warning` for things that deserve attention, `error` for failures.
- **Never log secrets**: passwords, tokens, full card numbers or personal details you do not need.
- Rotate log files so the disk does not fill up. In `.env`, use the daily channel:

```ini .env
LOG_CHANNEL=stack
LOG_STACK=daily
LOG_DAILY_DAYS=14
```

For anything beyond one server, ship logs to a central service where you can filter by `request_id`.

## Where to go from here

You now have an API that is organised in clear layers, protects its data with policies and tokens, keeps slow work off the request, and behaves well when clients retry or misbehave. These are the same building blocks used in much larger systems.

That completes this series for now. If something here was unclear or you spot a mistake, [get in touch](../../../index.html#contact) and I will improve it.

## Recap

- **Rate limit** the API in general and the login route strictly.
- Use **idempotency keys** for any action that must not happen twice.
- Give every request an **ID**, log it everywhere, and return it in a header.
- Log **events with context**, and never log secrets.
