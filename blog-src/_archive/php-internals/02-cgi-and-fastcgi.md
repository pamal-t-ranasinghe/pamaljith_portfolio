---
title: CGI and FastCGI, the idea behind PHP-FPM
description: How the original CGI model worked, why starting a process per request is slow, and how FastCGI keeps workers alive and talks to the web server over a socket.
date: 2026-12-03
---

Before PHP-FPM there was CGI, and understanding it makes everything else in this series easier. In this part we look at the original model, its weakness, and the idea that fixed it.

## CGI: one process per request

**CGI** (Common Gateway Interface) is a simple contract between a web server and a program. When a request arrives, the web server:

1. Starts the program (for PHP, the `php-cgi` binary).
2. Passes request information through **environment variables**, such as `REQUEST_METHOD`, `QUERY_STRING`, `SCRIPT_FILENAME`, `CONTENT_TYPE` and `CONTENT_LENGTH`.
3. Sends the request body to the program's **standard input**.
4. Reads the response from the program's **standard output**. The program prints headers first, then a blank line, then the body.
5. Waits for the process to exit.

A CGI script does not even need to be PHP. This is a valid one:

```bash hello.cgi
#!/bin/sh
echo "Content-Type: text/plain"
echo ""
echo "Method: $REQUEST_METHOD, query: $QUERY_STRING"
```

It is beautifully simple and well isolated: a crash in one request cannot affect another. The problem is cost.

## Why CGI is slow for PHP

For every single request, a PHP CGI setup has to:

- create a new operating-system process,
- read and parse `php.ini`,
- load and initialize every extension,
- compile your script from source to opcodes,
- and then tear all of it down again.

For a tiny script, the startup work can cost more than the script itself. OPcache cannot help either, because its shared memory lives and dies with the process. This is why plain CGI is rarely used for PHP any more.

## FastCGI: keep the workers alive

**FastCGI** keeps the same idea (the web server hands a request to an application and gets a response) but changes two things:

- The application process is **long-running**. It starts once, then handles many requests one after another.
- The web server and the application talk over a **socket** (a TCP port or a Unix socket) using a small binary protocol, instead of environment variables and pipes.

Startup costs are now paid once per worker, not once per request. Extensions are already loaded, `php.ini` is already parsed, and OPcache keeps compiled scripts in memory.

## What travels over the FastCGI connection

The protocol is a stream of small records. For a PHP request, the web server sends:

- **Parameters** (the same information CGI put in environment variables, which become `$_SERVER` in PHP),
- the **request body** (stdin),

and PHP replies with:

- the **response** (stdout: headers, blank line, body),
- and optionally error output (stderr).

This is why the web server configuration matters so much. When Nginx sends `SCRIPT_FILENAME`, it is telling PHP which file to run, and PHP trusts it. We use that fact in [part 4](../04-nginx-and-php-fpm/index.html).

Your PHP code sees these parameters in `$_SERVER`:

```php params.php
<?php
echo $_SERVER['REQUEST_METHOD'];   // GET
echo $_SERVER['REQUEST_URI'];      // /courses?page=2
echo $_SERVER['SCRIPT_FILENAME'];  // /var/www/app/public/index.php
echo $_SERVER['QUERY_STRING'];     // page=2
```

## One worker, one request at a time

A FastCGI worker in PHP handles **one request at a time**. If a request takes two seconds, that worker is busy for two seconds. To serve many users at once you need many workers, and someone has to start them, watch them, and replace the ones that die.

That "someone" is the process manager, and for PHP it is PHP-FPM.

## Summary

CGI starts a process for every request, which is simple but slow. FastCGI keeps workers alive and talks to the web server over a socket, which removes the repeated startup cost. Next, [PHP-FPM explained](../03-php-fpm-explained/index.html) shows how those workers are managed.
