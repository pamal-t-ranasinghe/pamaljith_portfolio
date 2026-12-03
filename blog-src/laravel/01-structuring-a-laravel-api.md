---
title: Structuring a Laravel API that stays easy to change
description: Set up a new Laravel API project and choose a folder structure and request flow that keep controllers, business rules and data access apart.
date: 2026-10-06
---

Most Laravel projects start tidy and slowly turn into a place where every controller is 300 lines long and nobody wants to touch the payment code. This series shows a simple way to avoid that. We will build a small **courses API**, where teachers create courses and students browse them, and we will add one idea per part.

By the end of the series you will have an API with clear layers, token authentication, background jobs and the reliability basics that real traffic demands.

This first part is about the foundation: how to create the project, where files go, and how a request travels through your code.

## What you need

- PHP 8.2 or newer and Composer
- A database (the default SQLite file is fine for learning; MySQL or PostgreSQL work the same way)
- Laravel 11 or newer. The code in this series uses the current project layout, where routes and middleware are configured in `bootstrap/app.php`.

## Create the project

```bash
composer create-project laravel/laravel courses-api
cd courses-api
php artisan install:api
```

The `install:api` command does three useful things: it installs Laravel Sanctum (we use it for tokens in [part 4](../04-token-authentication-with-sanctum/index.html)), creates `routes/api.php`, and publishes the migration for the tokens table. Say yes when it offers to run the migrations.

Next, open `app/Models/User.php` and make sure the `HasApiTokens` trait is used. Add it if it is missing:

```php app/Models/User.php
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    use HasApiTokens, HasFactory, Notifiable;
    // ...
}
```

Start the dev server with `php artisan serve` and you have a working API skeleton.

## The request flow

Before choosing folders, decide how a request should travel. This is the whole idea of the series in one picture:

```text
Route
  → Middleware           (authentication, rate limits, request IDs)
  → Form Request         (validate and authorise the input)
  → Controller           (translate HTTP into a method call, nothing more)
  → Service              (business rules: "can this course be published?")
  → Repository           (database queries)
  → Model
  ← API Resource         (shape the JSON that goes back)
```

Each step has **one job**. When something breaks, you know which layer to open. When a rule changes, you change it in one place.

| Layer | Knows about | Should never |
| --- | --- | --- |
| Controller | HTTP requests and responses | Contain business rules or queries |
| Service | Business rules and other services | Read from `$request` or build JSON |
| Repository | Eloquent and the database | Decide whether an action is allowed |
| Resource | How a model looks as JSON | Query the database |

## Where files go

Laravel does not force a structure, so pick one and stay consistent. This is a good starting layout:

```text
app/
├── Enums/                  CourseStatus.php
├── Exceptions/             domain exceptions
├── Http/
│   ├── Controllers/Api/V1/ thin controllers
│   ├── Middleware/         your own middleware
│   ├── Requests/           form requests (validation)
│   └── Resources/          API resources (response shape)
├── Models/
├── Policies/               who may do what
├── Repositories/           interfaces and Eloquent implementations
└── Services/               business rules
```

You will not create all of these today. Create a folder when you first need it.

## Version your routes from day one

Mobile apps and other clients cannot all update at the same moment. Putting a version in the URL lets you change the API later without breaking old clients. Laravel already prefixes everything in `routes/api.php` with `/api`, so add `v1` yourself:

```php routes/api.php
use Illuminate\Support\Facades\Route;

Route::prefix('v1')->group(function () {
    Route::get('health', fn () => response()->json(['status' => 'ok']));
});
```

Visit `http://localhost:8000/api/v1/health` and you should see `{"status":"ok"}`. A health route like this is also what load balancers and uptime monitors call.

## Use enums instead of magic strings

A course is either a draft or published. Instead of scattering the strings `'draft'` and `'published'` through the code, use a backed enum. It gives you autocomplete and prevents typos:

```php app/Enums/CourseStatus.php
namespace App\Enums;

enum CourseStatus: string
{
    case Draft = 'draft';
    case Published = 'published';
}
```

## Do not over-engineer

Layers have a cost: more files and more jumping around. If you are building a tiny CRUD app, a controller that talks to a model is fine. Add a service when a rule appears that does not belong in a controller, and add a repository when queries become complex or you want to swap or fake the data source in tests. We introduce each layer exactly when the courses API needs it.

## Recap

- Create the project and run `php artisan install:api`.
- Think in a request flow where each layer has one job.
- Put routes under a version prefix.
- Use enums for fixed sets of values.

In [part 2](../02-thin-controllers-validation-and-resources/index.html) we build the first real endpoints with validation and clean JSON responses.
