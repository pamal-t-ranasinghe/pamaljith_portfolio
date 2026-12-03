---
title: Thin controllers, validation and API resources
description: Build the first courses endpoints with form requests for validation, API resources for clean JSON, and consistent error responses.
date: 2026-10-14
---

A controller has a small job: take the HTTP request, hand the work to someone else, and return a response. When controllers also validate input, apply business rules and shape JSON, they grow quickly and become hard to test. In this part we move validation and response shaping into their own classes so the controller stays short.

This builds on [part 1](../01-structuring-a-laravel-api/index.html), where we set up the project.

## The model and migration

Generate a model with a migration and a factory in one go:

```bash
php artisan make:model Course -mf
```

Define the table in the migration:

```php database/migrations/xxxx_create_courses_table.php
Schema::create('courses', function (Blueprint $table) {
    $table->id();
    $table->foreignId('user_id')->constrained()->cascadeOnDelete();
    $table->string('title');
    $table->text('description')->nullable();
    $table->unsignedInteger('price_cents')->default(0);
    $table->string('status')->default('draft');
    $table->timestamps();
});
```

Money is stored as whole cents in an integer. Floating point numbers cannot represent most decimal amounts exactly, so they are a bad fit for prices.

Then the model. Use the enum from part 1 as a cast, so `$course->status` is always a `CourseStatus`, never a loose string:

```php app/Models/Course.php
namespace App\Models;

use App\Enums\CourseStatus;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Course extends Model
{
    use HasFactory;

    protected $fillable = ['user_id', 'title', 'description', 'price_cents', 'status'];

    protected function casts(): array
    {
        return ['status' => CourseStatus::class];
    }

    public function owner(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }
}
```

Run `php artisan migrate`.

## Validation belongs in a form request

```bash
php artisan make:request StoreCourseRequest
php artisan make:request UpdateCourseRequest
```

```php app/Http/Requests/StoreCourseRequest.php
namespace App\Http\Requests;

use Illuminate\Foundation\Http\FormRequest;

class StoreCourseRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true; // who may do this is decided by policies (part 3)
    }

    public function rules(): array
    {
        return [
            'title' => ['required', 'string', 'max:120'],
            'description' => ['nullable', 'string', 'max:5000'],
            'price_cents' => ['required', 'integer', 'min:0'],
        ];
    }
}
```

The update request has the same rules, but each field is optional. Use `sometimes` so a client can send only the field it wants to change:

```php app/Http/Requests/UpdateCourseRequest.php
public function rules(): array
{
    return [
        'title' => ['sometimes', 'string', 'max:120'],
        'description' => ['sometimes', 'nullable', 'string', 'max:5000'],
        'price_cents' => ['sometimes', 'integer', 'min:0'],
    ];
}
```

When validation fails, Laravel stops before your controller runs and returns a `422` response with the error details. Your controller code only ever sees valid data.

## API resources control the JSON

Never return a model straight from a controller. A model exposes every column, including ones you add later and may not want to share. An API resource is an explicit description of what the outside world sees:

```bash
php artisan make:resource CourseResource
```

```php app/Http/Resources/CourseResource.php
namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class CourseResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'title' => $this->title,
            'description' => $this->description,
            'price_cents' => $this->price_cents,
            'status' => $this->status->value,
            'created_at' => $this->created_at->toIso8601String(),
        ];
    }
}
```

If you later rename a column, the JSON your clients depend on does not have to change.

## The controller

```bash
php artisan make:controller Api/V1/CourseController --api
```

```php app/Http/Controllers/Api/V1/CourseController.php
namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Http\Requests\StoreCourseRequest;
use App\Http\Requests\UpdateCourseRequest;
use App\Http\Resources\CourseResource;
use App\Models\Course;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;

class CourseController extends Controller
{
    public function index(): AnonymousResourceCollection
    {
        return CourseResource::collection(Course::query()->latest()->paginate(15));
    }

    public function store(StoreCourseRequest $request): JsonResponse
    {
        $course = Course::create([
            ...$request->validated(),
            'user_id' => $request->user()->id,
        ]);

        return CourseResource::make($course)->response()->setStatusCode(201);
    }

    public function show(Course $course): CourseResource
    {
        return CourseResource::make($course);
    }

    public function update(UpdateCourseRequest $request, Course $course): CourseResource
    {
        $course->update($request->validated());

        return CourseResource::make($course);
    }

    public function destroy(Course $course): Response
    {
        $course->delete();

        return response()->noContent();
    }
}
```

A few things to notice:

- Every method is a few lines long.
- `show(Course $course)` uses **route model binding**. Laravel loads the course for you and returns `404` automatically when the id does not exist.
- `paginate(15)` plus a resource collection gives you `data`, `links` and `meta` in the response with no extra work.
- `store` returns `201 Created`, and `destroy` returns `204 No Content`. Using the right status codes makes your API predictable.

> **Known gap.** As written, any logged-in user can update or delete any course. We close that properly with policies in [part 3](../03-service-and-repository-layers/index.html). Do not ship this version.

## Register the routes

```php routes/api.php
use App\Http\Controllers\Api\V1\CourseController;

Route::prefix('v1')->middleware('auth:sanctum')->group(function () {
    Route::apiResource('courses', CourseController::class);
});
```

`apiResource` creates the five routes in one line. Run `php artisan route:list` to see them.

## Always answer in JSON

By default Laravel may redirect a failed request to an HTML page if the client forgets the `Accept: application/json` header. For an API, that is the wrong behaviour. Tell Laravel that anything under `api/` should always get a JSON error:

```php bootstrap/app.php
->withExceptions(function (Exceptions $exceptions) {
    $exceptions->shouldRenderJsonWhen(
        fn (Request $request, Throwable $e) => $request->is('api/*') || $request->expectsJson()
    );
})
```

## Try it

Authentication arrives in part 4, but you can create a token by hand to test. In `php artisan tinker`:

```php tinker
User::factory()->create()->createToken('dev')->plainTextToken
```

Then call the API with that token:

```bash
curl -X POST http://localhost:8000/api/v1/courses \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Accept: application/json" \
  -H "Content-Type: application/json" \
  -d '{"title":"Intro to Laravel","price_cents":2500}'
```

Send it again without the title and you should get a `422` with an `errors` object naming the field.

## Recap

- Form requests hold validation, so controllers only see valid data.
- Resources decide the JSON shape, so your database can change without breaking clients.
- Route model binding removes the "find or 404" code.
- Return honest status codes and always answer API clients in JSON.

Next, [part 3](../03-service-and-repository-layers/index.html): what to do when real business rules arrive.
