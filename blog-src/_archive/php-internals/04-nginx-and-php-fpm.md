---
title: Connecting Nginx to PHP-FPM
description: A working Nginx configuration for PHP-FPM, what each directive does, Unix socket versus TCP, and how to read 502, 504 and "File not found" errors.
date: 2026-12-03
---

Nginx serves static files itself but cannot run PHP. It forwards PHP requests to PHP-FPM over FastCGI. This part walks through a working configuration line by line, then shows how to debug the usual errors.

## A working server block

```nginx /etc/nginx/sites-available/app.conf
server {
    listen 80;
    server_name example.com;

    root /var/www/app/public;
    index index.php;

    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

    location ~ \.php$ {
        try_files $uri =404;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        fastcgi_pass unix:/run/php/php8.3-fpm.sock;
    }

    location ~ /\.(?!well-known) {
        deny all;
    }
}
```

## What each part does

**`root /var/www/app/public;`** Point the root at the public folder, not the project folder. Frameworks like Laravel keep `.env`, source code and vendor files outside it, so they are never reachable from the web.

**`location /` with `try_files`.** Nginx first looks for a real file matching the URL, then a directory, and if neither exists it hands the request to `index.php`. This is the "front controller" pattern, and it is how `/courses/5` reaches your router.

**`location ~ \.php$`.** Any request that ends up at a PHP file is passed to PHP-FPM.

**`try_files $uri =404;`** Return 404 when the PHP file does not exist, instead of sending a bad path to PHP-FPM. It is a small line with real security value.

**`include fastcgi_params;`** Loads the standard list of parameters (`REQUEST_METHOD`, `QUERY_STRING`, `REMOTE_ADDR` and others).

**`SCRIPT_FILENAME`.** This tells PHP-FPM which file to execute. Remember from [part 2](../02-cgi-and-fastcgi/index.html) that PHP trusts this value. If it is wrong, PHP cannot find the script.

**`fastcgi_pass`.** The address of the PHP-FPM pool. It must match the `listen` setting in the pool file.

On Debian and Ubuntu, `include snippets/fastcgi-php.conf;` is a ready-made shortcut that sets most of this for you.

## Unix socket or TCP?

PHP-FPM can listen in two ways:

```nginx
fastcgi_pass unix:/run/php/php8.3-fpm.sock;   # Unix socket
fastcgi_pass 127.0.0.1:9000;                  # TCP port
```

- A **Unix socket** is a file on the same machine. It has slightly less overhead and is controlled by file permissions (`listen.owner` and `listen.group` in the pool, which must let the Nginx user connect).
- **TCP** is needed when Nginx and PHP-FPM are on different machines or in different containers, for example in Docker, where Nginx talks to `php:9000`.

For a single server, a socket is a good default. For containers, use TCP and keep the port private to your internal network.

## Reading the common errors

**502 Bad Gateway.** Nginx could not talk to PHP-FPM. Check that the service is running (`systemctl status php8.3-fpm`), that `fastcgi_pass` matches the pool's `listen`, and that the socket permissions allow the Nginx user.

**504 Gateway Timeout.** PHP-FPM took too long. Either the code is slow, or all workers are busy so the request waited. Look at the slow log and the worker status. You can raise `fastcgi_read_timeout`, but fix the cause first.

**"File not found." or "Primary script unknown".** PHP-FPM received a `SCRIPT_FILENAME` that does not exist. Check `root`, the `SCRIPT_FILENAME` line, and that the PHP-FPM user can read the files. In containers, Nginx and PHP must see the project at the same path.

**Download instead of page.** Nginx is serving the `.php` file as plain text because the PHP location block is missing or not matching.

The Nginx log is `/var/log/nginx/error.log`, and the PHP-FPM log is usually `/var/log/php8.3-fpm.log`. Read both when something fails.

## Check your configuration

```bash
sudo nginx -t
sudo systemctl reload nginx
```

## Summary

Nginx maps URLs to files, forwards PHP requests to PHP-FPM with `fastcgi_pass`, and tells it what to run through `SCRIPT_FILENAME`. With the connection working, the last part is making it fast and stable: [tuning PHP-FPM and OPcache](../05-tuning-php-fpm-and-opcache/index.html).
