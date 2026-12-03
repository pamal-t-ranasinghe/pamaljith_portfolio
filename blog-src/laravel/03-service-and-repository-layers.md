---
title: Service and repository layers, and when to use them
description: Move business rules into a service, data access into a repository, and permissions into policies, without turning the project into a maze of files.
date: 2026-10-29
---

So far our controller only creates, reads, updates and deletes rows. That works until the first real business rule arrives. Ours is simple:

> A course can only be published if it has a description and a price above zero.

Where should that rule live? Not in the controller, because a console command or a queued job might also publish a course and would have to copy the rule. Not in the model either, if the rule needs other services or a transaction. This is the moment to introduce a **service**.

This is part 3 of the series. In [part 2](../02-thin-controllers-validation-and-resources/index.html) we built the CRUD endpoints.

## A service holds the rule

A service is a plain PHP class. It has no idea about HTTP, requests or JSON. It receives plain values and models, applies the rules, and returns a result or throws a clear error.

First a small exception that describes what went wrong in business terms:

```php app/Exceptions/CourseCannotBePublished.php
namespace App\Exceptions;

use DomainException;

class CourseCannotBePublished extends DomainException
{
    public static function missingDetails(): self
    {
        return new self('A course needs a description and a price before it can be published.');
    }
}
```

Then tell Laravel how to turn that exception into a response. The service stays free of HTTP code:

```php bootstrap/app.php
->withExceptions(function (Exceptions $exceptions) {
    $exceptions->render(function (CourseCannotBePublished $e) {
        return response()->json(['message' => $e->getMessage()], 422);
    });
})
```

## A repository hides the queries

A repository is the only place that knows how courses are fetched and stored. The service asks it for what it needs through an interface:

```php app/Repositories/CourseRepositoryInterface.php
namespace App\Repositories;

use App\Models\Course;
use Illuminate\Contracts\Pagination\LengthAwarePaginator;

interface CourseRepositoryInterface
{
    public function paginatePublished(int $perPage = 15): LengthAwarePaginator;

    public function create(array $data): Course;

    public function update(Course $course, array $data): Course;
}
```

```php app/Repositories/EloquentCourseRepository.php
namespace App\Repositories;

use App\Enums\CourseStatus;
use App\Models\Course;
use Illuminate\Contracts\Pagination\LengthAwarePaginator;

final class EloquentCourseRepository implements CourseRepositoryInterface
{
    public function paginatePublished(int $perPage = 15): LengthAwarePaginator
    {
        return Course::query()
            ->where('status', CourseStatus::Published->value)
            ->latest()
            ->paginate($perPage);
    }

    public function create(array $data): Course
    {
        return Course::create($data);
    }

    public function update(Course $course, array $data): Course
    {
        $course->update($data);

        return $course->refresh();
    }
}
```

Bind the interface to the implementation once, in the service provider. Laravel then injects the right class wherever the interface is requested:

```php app/Providers/AppServiceProvider.php
use App\Repositories\CourseRepositoryInterface;
use App\Repositories\EloquentCourseRepository;

public function register(): void
{
    $this->app->bind(CourseRepositoryInterface::class, EloquentCourseRepository::class);
}
```

## The service

```php app/Services/CourseService.php
namespace App\Services;

use App\Enums\CourseStatus;
use App\Exceptions\CourseCannotBePublished;
use App\Models\Course;
use App\Models\User;
use App\Repositories\CourseRepositoryInterface;
use Illuminate\Support\Facades\DB;

class CourseService
{
    public function __construct(private readonly CourseRepositoryInterface $courses) {}

    public function create(User $owner, array $data): Course
    {
        return $this->courses->create([...$data, 'user_id' => $owner->id]);
    }

    public function publish(Course $course): Course
    {
        if (blank($course->description) || $course->price_cents <= 0) {
            throw CourseCannotBePublished::missingDetails();
        }

        return DB::transaction(function () use ($course) {
            return $this->courses->update($course, ['status' => CourseStatus::Published]);
        });
    }
}
```

The `DB::transaction` looks like overkill for one update, but it is where later steps go (for example, writing an audit record). We will add a queued notification here in [part 5](../05-queues-jobs-and-email-verification/index.html), and wrapping the work in a transaction means it either all happens or none of it does.

## Policies decide who may do what

Remember the gap from part 2? Anyone could edit anyone's course. A **policy** answers the question "may this user do this to this model?":

```bash
php artisan make:policy CoursePolicy --model=Course
```

```php app/Policies/CoursePolicy.php
namespace App\Policies;

use App\Models\Course;
use App\Models\User;

class CoursePolicy
{
    public function update(User $user, Course $course): bool
    {
        return $user->id === $course->user_id;
    }

    public function delete(User $user, Course $course): bool
    {
        return $user->id === $course->user_id;
    }

    public function publish(User $user, Course $course): bool
    {
        return $user->id === $course->user_id;
    }
}
```

Laravel finds `CoursePolicy` automatically because its name matches the `Course` model.

## The controller shrinks again

Inject the service and ask the gate before acting. Only the changed methods are shown:

```php app/Http/Controllers/Api/V1/CourseController.php
use Illuminate\Support\Facades\Gate;

public function __construct(private readonly CourseService $courses) {}

public function store(StoreCourseRequest $request): JsonResponse
{
    $course = $this->courses->create($request->user(), $request->validated());

    return CourseResource::make($course)->response()->setStatusCode(201);
}

public function update(UpdateCourseRequest $request, Course $course): CourseResource
{
    Gate::authorize('update', $course);
    $course->update($request->validated());

    return CourseResource::make($course);
}

public function destroy(Course $course): Response
{
    Gate::authorize('delete', $course);
    $course->delete();

    return response()->noContent();
}

public function publish(Course $course): CourseResource
{
    Gate::authorize('publish', $course);

    return CourseResource::make($this->courses->publish($course));
}
```

Add the route, inside the same `v1` group:

```php routes/api.php
Route::post('courses/{course}/publish', [CourseController::class, 'publish']);
```

A user who is not the owner now gets `403 Forbidden`, and a course without a price gets a clear `422`.

## Test the rule, not the plumbing

Because the rule lives in the service and is exposed through one endpoint, a small feature test covers it:

```php tests/Feature/PublishCourseTest.php
namespace Tests\Feature;

use App\Models\Course;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PublishCourseTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_course_without_a_price_cannot_be_published(): void
    {
        $user = User::factory()->create();
        $course = Course::create([
            'user_id' => $user->id,
            'title' => 'Intro to Laravel',
            'description' => 'A first course.',
            'price_cents' => 0,
        ]);

        Sanctum::actingAs($user);

        $this->postJson("/api/v1/courses/{$course->id}/publish")->assertStatus(422);
    }

    public function test_another_user_cannot_publish_my_course(): void
    {
        $course = Course::create([
            'user_id' => User::factory()->create()->id,
            'title' => 'Intro to Laravel',
            'description' => 'A first course.',
            'price_cents' => 2500,
        ]);

        Sanctum::actingAs(User::factory()->create());

        $this->postJson("/api/v1/courses/{$course->id}/publish")->assertForbidden();
    }
}
```

## Do you really need a repository?

Be honest about this one. Eloquent is already an abstraction over the database, so a repository that only forwards calls to Eloquent adds files and nothing else. A repository earns its place when:

- the same complex query is needed in several places,
- you want to test a service without a database by giving it a fake repository,
- you may really change where the data comes from (another database, an external API, a cache).

If none of that applies to a feature, let the service use Eloquent directly. A service without a repository is still a good design. A repository without a reason is clutter.

## Recap

- Business rules go in **services**, not controllers or models.
- Queries that deserve a name go in **repositories**, behind an interface.
- **Policies** answer "who may do this?".
- Throw meaningful exceptions in the service and turn them into responses once, in `bootstrap/app.php`.

Next, [part 4](../04-token-authentication-with-sanctum/index.html): real login and tokens.
