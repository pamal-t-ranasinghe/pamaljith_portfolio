---
title: Queues, jobs and email verification
description: Move slow work out of the request with queued jobs, send verification emails in the background, and learn how retries, failures and transactions behave.
date: 2026-11-16
---

Sending an email takes time. So does resizing an image or calling an SMS gateway. If you do these inside the request, the user waits, and a slow or failing provider turns into a slow or failing API. A **queue** fixes this: the request writes a small "please do this later" record and returns immediately, and a separate **worker** process does the slow work.

This is part 5. In [part 3](../03-service-and-repository-layers/index.html) we left room in the publish transaction for exactly this.

## Set up the queue

Laravel needs somewhere to keep waiting jobs. The simplest choice is your database, which needs no extra software:

```ini .env
QUEUE_CONNECTION=database
```

New Laravel projects include the migration for the `jobs` and `failed_jobs` tables, so `php artisan migrate` is enough. Then start a worker in a separate terminal:

```bash
php artisan queue:work
```

Nothing is processed unless a worker is running. In production you do not start it by hand. A process manager such as Supervisor or systemd keeps it alive and restarts it, and you run `php artisan queue:restart` during each deploy so workers load the new code. When traffic grows, switch `QUEUE_CONNECTION` to Redis without changing any job code.

## Verify email addresses in the background

Laravel's `MustVerifyEmail` contract and notification already do most of the work. Mark the model:

```php app/Models/User.php
use Illuminate\Contracts\Auth\MustVerifyEmail;

class User extends Authenticatable implements MustVerifyEmail
{
    // ...
}
```

By default the verification email is sent immediately. To queue it, extend Laravel's notification and add `ShouldQueue`:

```php app/Notifications/VerifyEmailQueued.php
namespace App\Notifications;

use Illuminate\Auth\Notifications\VerifyEmail;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;

class VerifyEmailQueued extends VerifyEmail implements ShouldQueue
{
    use Queueable;
}
```

Then tell the user model to use it:

```php app/Models/User.php
use App\Notifications\VerifyEmailQueued;

public function sendEmailVerificationNotification(): void
{
    $this->notify(new VerifyEmailQueued);
}
```

Call `$user->sendEmailVerificationNotification()` after registering. The register request now returns instantly, and the email goes out a moment later from the worker.

### The verification link

The email contains a **signed URL**: a link with a signature that proves it came from your app and was not edited. An API has no web routes, so define the route that Laravel's notification expects, named `verification.verify`:

```php routes/api.php
use App\Http\Controllers\Api\V1\VerifyEmailController;

Route::get('email/verify/{id}/{hash}', VerifyEmailController::class)
    ->middleware(['signed', 'throttle:6,1'])
    ->name('verification.verify');
```

```php app/Http/Controllers/Api/V1/VerifyEmailController.php
namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Auth\Events\Verified;
use Illuminate\Http\JsonResponse;

class VerifyEmailController extends Controller
{
    public function __invoke(string $id, string $hash): JsonResponse
    {
        $user = User::findOrFail($id);

        abort_unless(hash_equals(sha1($user->getEmailForVerification()), $hash), 403);

        if (! $user->hasVerifiedEmail()) {
            $user->markEmailAsVerified();
            event(new Verified($user));
        }

        return response()->json(['message' => 'Email verified.']);
    }
}
```

Two checks protect this route: the `signed` middleware rejects any link whose signature does not match, and the hash check makes sure the link belongs to that user's current email address.

If your front end is a separate app, you usually want the link to open a page there instead. `VerifyEmail::createUrlUsing()` lets you build that URL. Let the front end call this API route when the page loads.

A "resend" endpoint is one line behind `auth:sanctum` and a throttle:

```php routes/api.php
Route::post('email/resend', function (Request $request) {
    $request->user()->sendEmailVerificationNotification();

    return response()->noContent();
})->middleware(['auth:sanctum', 'throttle:3,1']);
```

## Your own jobs

Notifications are one use of the queue. Any slow task can be a job. Suppose publishing a course should notify subscribers:

```bash
php artisan make:job NotifySubscribersOfCourse
```

```php app/Jobs/NotifySubscribersOfCourse.php
namespace App\Jobs;

use App\Models\Course;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;

class NotifySubscribersOfCourse implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    /** Seconds to wait before each retry. */
    public array $backoff = [10, 60, 300];

    public function __construct(public Course $course) {}

    public function handle(): void
    {
        // send the notifications here
    }
}
```

`SerializesModels` stores only the course **id** in the queue and loads a fresh copy when the job runs. That is why the job sees current data, and why you should never rely on the model being exactly as it was when you dispatched.

Dispatch it from the service, in the publish method from part 3:

```php app/Services/CourseService.php
return DB::transaction(function () use ($course) {
    $published = $this->courses->update($course, ['status' => CourseStatus::Published]);

    NotifySubscribersOfCourse::dispatch($published)->afterCommit();

    return $published;
});
```

**`afterCommit()` matters.** Without it, a fast worker can pick up the job before the transaction has committed, find the old data, and notify about a course that still looks like a draft. With it, the job is only dispatched once the data is safely saved, and it is dropped if the transaction rolls back.

## Retries and failures

Jobs fail: the mail server is down, an API times out. Laravel retries up to `$tries` times, waiting as long as `$backoff` says. When all attempts are used, the job lands in the `failed_jobs` table, where you can inspect and retry it:

```bash
php artisan queue:failed
php artisan queue:retry all
```

You can also react to a final failure by adding a `failed(Throwable $e)` method to the job, for example to log it or alert someone.

Because a job can run more than once (a retry, or a worker that crashed halfway), design jobs to be **safe to repeat**. Sending the same "course published" email twice is annoying; charging a card twice is a disaster. Check whether the work was already done before doing it.

## Test without running a worker

In tests you do not want real jobs to run. `Queue::fake()` replaces the queue and lets you assert what would have been dispatched:

```php tests/Feature/PublishCourseTest.php
use App\Jobs\NotifySubscribersOfCourse;
use Illuminate\Support\Facades\Queue;

public function test_publishing_dispatches_the_notification_job(): void
{
    Queue::fake();

    $user = User::factory()->create();
    $course = Course::create([
        'user_id' => $user->id,
        'title' => 'Intro to Laravel',
        'description' => 'A first course.',
        'price_cents' => 2500,
    ]);

    Sanctum::actingAs($user);
    $this->postJson("/api/v1/courses/{$course->id}/publish")->assertOk();

    Queue::assertPushed(NotifySubscribersOfCourse::class);
}
```

## Recap

- Put slow or unreliable work in a **queued job** and run a **worker**.
- Queue the verification email by extending `VerifyEmail` and implementing `ShouldQueue`.
- Use `afterCommit()` when a job depends on data from a transaction.
- Set `$tries` and `$backoff`, watch `failed_jobs`, and make jobs safe to repeat.

In the last part, [part 6](../06-rate-limiting-idempotency-and-logging/index.html), we make the API dependable under real traffic.
