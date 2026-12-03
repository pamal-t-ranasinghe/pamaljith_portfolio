---
title: How a PHP request really works
description: What happens between a browser asking for a page and PHP returning HTML, and why PHP needs a SAPI to talk to the outside world.
date: 2026-12-03
---

Most of us write PHP for years without asking a simple question: **who actually runs my code?** A web server like Nginx or Apache does not understand PHP. Something has to connect the two, and the way that connection is made decides how fast, how safe and how scalable your application is.

This series opens that box. We will go from the basic request flow to CGI, FastCGI, PHP-FPM, the Nginx setup and finally tuning. This first part gives you the map.

## PHP is a library with a front door

The PHP engine (the Zend engine plus the standard extensions) is a piece of C code that can parse and run PHP scripts. To use it, a program has to embed it and give it a way to receive input and send output. That "front door" is called a **SAPI**, the Server API.

The common ones are:

- **cli**: what runs when you type `php script.php` in a terminal. Input comes from arguments and stdin, output goes to stdout.
- **fpm-fcgi**: PHP-FPM, the standard way to serve PHP behind Nginx or Apache today.
- **cgi-fcgi**: the older stand-alone CGI/FastCGI binary.
- **apache2handler**: `mod_php`, where PHP lives inside the Apache process itself.

You can see which one you are running:

```bash
php -v
# PHP 8.3.x (cli) ...   <- the word in brackets is the SAPI
```

```php check.php
<?php
echo PHP_SAPI; // "cli" in a terminal, "fpm-fcgi" under PHP-FPM
```

The same code behaves slightly differently under each SAPI. For example, `$_SERVER['REQUEST_METHOD']` exists for a web request but not on the command line, and `php.ini` is often a separate file for each SAPI.

## The three ways to connect a web server to PHP

1. **Inside the web server (mod_php).** PHP is loaded into every Apache worker. It is simple and fast to call, but every worker carries the memory cost of PHP, even when it serves a plain image.
2. **A new process per request (CGI).** The web server starts a PHP process for each request. Simple and isolated, but slow.
3. **A pool of long-running PHP processes (FastCGI / PHP-FPM).** The web server keeps a connection to workers that stay alive between requests. This is what almost everyone uses now.

The next parts of the series cover options 2 and 3 in detail.

## The life of one request

Here is what happens when a browser asks for `https://example.com/courses`:

1. The browser sends an HTTP request to the web server.
2. The web server decides this request needs PHP (for example because the path ends in `.php`, or because everything is routed to `index.php`).
3. It passes the request details to a PHP process: the method, the URL, the headers, the request body and the path of the script to run.
4. PHP starts a fresh request context, runs the script, and builds the response.
5. PHP hands the output and headers back, the web server forwards them to the browser, and PHP **throws away everything** from that request.

Step 5 is the heart of PHP's design. PHP is **share-nothing**: variables, objects and open connections created while handling one request do not survive into the next one. That is why a PHP app can run on many workers without them stepping on each other, and also why every request pays the cost of booting your framework again.

## What stays and what goes

Inside one long-running worker process, PHP has two lifetimes:

- **Process lifetime.** Extensions are loaded once when the worker starts. Compiled scripts can be kept in shared memory by OPcache and reused by many requests.
- **Request lifetime.** Your variables, your `$_GET` and `$_POST`, your objects. Created at the start of the request, destroyed at the end.

Keeping these two apart explains many everyday facts: why a static property resets between requests, why OPcache makes PHP so much faster, and why a memory leak in a long-running worker can build up over time.

## Summary

PHP does not serve web pages by itself. A SAPI connects it to the outside, and for web traffic the best choice is a pool of FastCGI workers (PHP-FPM) behind a web server. In the next part we look at how that idea started with plain CGI, and why FastCGI replaced it: [CGI and FastCGI, the idea behind PHP-FPM](../02-cgi-and-fastcgi/index.html).
