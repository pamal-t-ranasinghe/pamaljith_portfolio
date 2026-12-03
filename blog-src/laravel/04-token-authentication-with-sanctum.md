---
title: Token authentication with Laravel Sanctum
description: Add register, login and logout to the API with Sanctum tokens, limit what each token can do with abilities, and understand how to handle expiry and refresh.
date: 2026-11-05
---

Until now we created tokens by hand in tinker. Real users need to register, log in and log out. Laravel Sanctum gives us a small, reliable way to do that with API tokens. This is part 4; [part 3](../03-service-and-repository-layers/index.html) covered services and policies.

## Which Sanctum mode do you need?

Sanctum has two modes, and mixing them up is a common source of confusion:

- **Cookie-based sessions** are for a single-page app on the same top-level domain as your API. The browser stores a secure cookie.
- **API tokens** are for mobile apps, desktop apps, third-party clients and servers. The client sends the token in an `Authorization: Bearer` header.

We are building an API for any client, so we use tokens. Everything we need was installed by `php artisan install:api` in part 1, and the `HasApiTokens` trait is already on the `User` model.

## Register

```bash
php artisan make:request RegisterRequest
php artisan make:request LoginRequest
php artisan make:controller Api/V1/AuthController
```

```php app/Http/Requests/RegisterRequest.php
use Illuminate\Validation\Rules\Password;

public function authorize(): bool
{
    return true;
}

public function rules(): array
{
    return [
        'name' => ['required', 'string', 'max:100'],
        'email' => ['required', 'email', 'max:190', 'unique:users,email'],
        'password' => ['required', 'confirmed', Password::min(8)],
    ];
}
```

```php app/Http/Requests/LoginRequest.php
public function authorize(): bool
{
    return true;
}

public function rules(): array
{
    return [
        'email' => ['required', 'email'],
        'password' => ['required', 'string'],
    ];
}
```

The `User` model casts `password` as `hashed`, so assigning a plain password stores a hash. You never call `Hash::make` by hand when creating users this way.

## The auth controller

```php app/Http/Controllers/Api/V1/AuthController.php
namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Http\Requests\LoginRequest;
use App\Http\Requests\RegisterRequest;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\ValidationException;

class AuthController extends Controller
{
    public function register(RegisterRequest $request): JsonResponse
    {
        $user = User::create($request->validated());

        return $this->tokenResponse($user, 201);
    }

    public function login(LoginRequest $request): JsonResponse
    {
        $user = User::where('email', $request->validated('email'))->first();

        if (! $user || ! Hash::check($request->validated('password'), $user->password)) {
            // Same message for "no such user" and "wrong password", so the API
            // does not reveal which emails are registered.
            throw ValidationException::withMessages([
                'email' => ['These credentials do not match our records.'],
            ]);
        }

        return $this->tokenResponse($user);
    }

    public function logout(Request $request): Response
    {
        $request->user()->currentAccessToken()->delete();

        return response()->noContent();
    }

    private function tokenResponse(User $user, int $status = 200): JsonResponse
    {
        $expiresAt = now()->addHours(12);
        $token = $user->createToken('api', ['courses:read', 'courses:write'], $expiresAt);

        return response()->json([
            'token_type' => 'Bearer',
            'access_token' => $token->plainTextToken,
            'expires_at' => $expiresAt->toIso8601String(),
        ], $status);
    }
}
```

Three details worth understanding:

1. `createToken` returns the token **once**. Sanctum stores only a hash in the database, so a leaked database does not leak usable tokens. If the client loses the token, it logs in again.
2. The second argument is a list of **abilities**, and the third is an **expiry**. A token that never expires is a risk, so always set one.
3. Logout deletes only the token that made the request, so a user stays logged in on their other devices.

## Routes

```php routes/api.php
use App\Http\Controllers\Api\V1\AuthController;

Route::prefix('v1')->group(function () {
    Route::post('register', [AuthController::class, 'register']);
    Route::post('login', [AuthController::class, 'login']);

    Route::middleware('auth:sanctum')->group(function () {
        Route::post('logout', [AuthController::class, 'logout']);
        Route::apiResource('courses', CourseController::class);
        // ...
    });
});
```

Try it:

```bash
curl -X POST http://localhost:8000/api/v1/login \
  -H "Accept: application/json" -H "Content-Type: application/json" \
  -d '{"email":"teacher@example.com","password":"secret-password"}'
```

Copy the `access_token` from the response and send it as `Authorization: Bearer <token>` on later requests.

## Abilities: tokens that can do less

A token does not have to be all-powerful. Maybe a reporting tool should read courses but never change them. Register Sanctum's ability middleware under short names:

```php bootstrap/app.php
use Laravel\Sanctum\Http\Middleware\CheckAbilities;
use Laravel\Sanctum\Http\Middleware\CheckForAnyAbility;

->withMiddleware(function (Middleware $middleware) {
    $middleware->alias([
        'abilities' => CheckAbilities::class,      // token needs ALL listed abilities
        'ability' => CheckForAnyAbility::class,    // token needs ANY listed ability
    ]);
})
```

Then protect write routes:

```php routes/api.php
Route::post('courses', [CourseController::class, 'store'])
    ->middleware('abilities:courses:write');
```

A token created with only `courses:read` now gets `403` when it tries to create a course. Abilities are checked **in addition to** policies: the ability says what the token may do at all, and the policy says whether this user may do it to this particular course.

## Expiry and refresh

Sanctum can expire tokens for you. Set a default lifetime in minutes in `config/sanctum.php`:

```php config/sanctum.php
'expiration' => 60 * 12, // 12 hours; null means tokens never expire
```

A token created with an explicit `expires_at`, as we did above, uses that instead.

Sanctum has no built-in "refresh token" feature, but a common pattern uses only what Sanctum already offers. Issue **two** tokens at login with different abilities and lifetimes:

```php refresh pattern
$access = $user->createToken('access', ['courses:read', 'courses:write'], now()->addMinutes(30));
$refresh = $user->createToken('refresh', ['issue-access-token'], now()->addDays(30));
```

The short-lived access token is sent on every request. The long-lived refresh token is used for one thing only: an endpoint protected by `abilities:issue-access-token` that deletes the old pair and returns a fresh one. If an access token leaks, it is useless after half an hour, and users are not forced to log in constantly.

## Security checklist

- Serve the API over **HTTPS only**. A bearer token sent over plain HTTP can be stolen.
- Rate limit the login route (we do this in [part 6](../06-rate-limiting-idempotency-and-logging/index.html)).
- When a user changes their password, revoke their tokens with `$user->tokens()->delete()`.
- On the client, store tokens in the platform's secure storage. In a browser, prefer Sanctum's cookie mode over keeping tokens in `localStorage`, where any injected script can read them.

## Recap

- Use Sanctum **tokens** for API clients and set an expiry on every token.
- Return the same error for unknown email and wrong password.
- Use **abilities** to give tokens only the access they need.
- Combine a short-lived access token with a refresh token when users should stay logged in.

Next, [part 5](../05-queues-jobs-and-email-verification/index.html): sending email without making users wait.
