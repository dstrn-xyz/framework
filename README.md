<p align="center">
  <a href="https://framework.dstrn.xyz" target="_blank"><img src="https://raw.githubusercontent.com/dstrn-xyz/docs/refs/heads/main/.images/text_logo.png" width="400"></a>
</p>
<p align="center">
a fully integrated javascript application framework built around architectural consistency, deterministic behavior, and performance.
</p>

<p align="center">
  <a href="https://github.com/dstrn-xyz/framework/actions"><img src="https://github.com/dstrn-xyz/framework/actions/workflows/tests.yml/badge.svg" alt="build status"></a>
  <img src="https://img.shields.io/badge/version-0.21.0-d3ac5f" alt="version">
  <a href="https://raw.githubusercontent.com/dstrn-xyz/docs/refs/heads/main/LICENSE"><img src="https://img.shields.io/badge/license-apache%202.0-blue.svg" alt="license"></a>
  <img src="https://img.shields.io/badge/established_in-2019-d3ac5f" alt="established in 2019">
  <a href="https://dstrn.xyz"><img src="https://img.shields.io/badge/copyright-dstrn-d46a6a" alt="copyright"></a>
</p>

## about dframework

dframework is an opinionated framework that enforces architectural consistency and deterministic behavior. it controls the complete application lifecycle including routing, rendering, components, styling, assets, state management, compilation, transport, and native runtime integration.

third party plugin marketplaces, adapter layers, and competing architectural patterns are intentionally rejected. dframework is designed to be used as a complete framework without partial adoption.

<a name="who-is-dframework-for"></a>

# who dframework is for

dframework targets developers who value integrated tooling, enforced conventions, architectural consistency, and minimal configuration. it provides deterministic application structure, long term maintainability, and framework controlled optimizations.

it may not suit developers who prefer custom stacks, third party plugin marketplaces, interchangeable tooling, progressive adoption, or extensive runtime customization.

<a name="developing-with-dframework"></a>

# developing with dframework

dframework removes architectural decision making, allowing developers to focus on application logic rather than tooling assembly.

routes are defined declaratively:

```javascript
Route.get('/', 'HomeController@index');
Route.post('/users', 'UserController@store').name('users.store');
```

controllers handle request logic:

```javascript
export default class UserController {
  async store(req) {
    const validation = validate(req.body, {
      email: 'required|email',
      password: 'required|min:8'
    });

    if (validation.fails()) {
      return abort(422).withErrors(validation.errors());
    }

    const user = await User.create({
      email: req.body.email,
      password: req.body.password
    });

    return json({ user });
  }
}
```

views use a compiled templating system:

```html
@extends('layouts.app')

@section('content')
  <div d-live="users" d-live-filter="active:1">
    @foreach(await User.where({ active: 1 }) as user)
      <div class="flex-row gap-05">
        {{ user.email }}
        <d-hold-button
          d-wire="user:destroy"
          d-wire-data="id:{{ user.id }}">delete</d-hold-button>
      </div>
    @endforeach
  </div>
@endsection
```

native application workflows:

```bash
dstrn simulate --ios
dstrn build --ios
```

the package entry point has no default export. import only by name:

```javascript
import { Model } from '@dstrn/framework';
```

<a name="quick-start"></a>

# quick start

```bash
npm install -g @dstrn/framework
dstrn init my-app
cd my-app
dstrn serve
```

<a name="philosophy"></a>

# philosophy

dframework follows core principles that shape its architecture:

## architectural consistency

applications should not require extensive architectural decisions. directory structure, lifecycle behavior, rendering flow, and framework conventions are intentionally enforced to ensure structural consistency across all dframework applications.

## closed world architecture

dframework assumes complete ownership of the application runtime. routing, rendering, styling, state management, compilation, and transport form a single coherent system without support for partial adoption.

## performance through coherence

performance emerges from architectural coherence and assumption density. by controlling the full lifecycle, the framework aggressively optimizes routing, middleware dispatch, rendering, serialization, hydration, template compilation, and memory allocation as a unified runtime rather than a collection of interchangeable libraries.

## convention over configuration

configuration is intentionally minimal. directory structure, lifecycle patterns, and architectural conventions are enforced by the framework, with configurations provided only when they reinforce this philosophy.

## forward evolution

compatibility layers are intentionally avoided. when architectural improvements require breaking changes, applications are expected to migrate forward, prioritizing internal consistency over long term backward compatibility.

<a name="non-goals"></a>

# non goals

the framework intentionally excludes:

- react, vue, angular
- vite and external bundler pipelines
- third party plugin marketplaces and adapter layers
- alternate rendering engines and routing systems
- configurable directory structures
- partial framework adoption

these restrictions are fundamental to maintaining architectural integrity.

<a name="why-dframework"></a>

# why dframework

modern development increasingly relies on fragmented tooling, layered abstractions, and interchangeable architectures, leading to configuration fatigue, dependency instability, architectural inconsistency, runtime overhead, and unpredictable application structure.

dframework takes an opposing approach by prioritizing coherence, predictability, deterministic architecture, integrated tooling, runtime efficiency, and long term maintainability.

constraints in dframework exist to strengthen system integrity rather than limit developers arbitrarily.

<a name="features"></a>

# features

dframework provides:
- integrated server side rendering
- surgical spa navigation
- reactivity systems
- native websocket support
- orm and query builder
- view compilation and templating
- asset compilation and minification
- utility styling system
- high performance UI components
- background jobs and scheduling
- localization and translations
- sessions, csrf, and security tooling
- native desktop and mobile runtime integration

<a name="performance"></a>

# performance

dframework achieves performance through its closed world runtime architecture with strong assumptions. by controlling the complete lifecycle, the framework optimizes across subsystem boundaries rather than relying on interchangeable abstractions.

benchmark results and methodology:

- [benchmarks](https://github.com/dstrn-xyz/benchmarks)

<a name="documentation"></a>

# documentation

## fundamentals

- [getting started](https://github.com/dstrn-xyz/docs/blob/main/getting-started/getting-started.md)
- [release notes](https://github.com/dstrn-xyz/docs/blob/main/getting-started/release-notes.md)
- [changelog](https://github.com/dstrn-xyz/docs/blob/main/getting-started/changelog.md)
- [project structure](https://github.com/dstrn-xyz/docs/blob/main/getting-started/project-structure.md)
- [configuration](https://github.com/dstrn-xyz/docs/blob/main/getting-started/configuration.md)
- [routing](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/routing.md)
- [controllers](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/controllers.md)
- [middleware](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/middlewares.md)
- [requests](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/requests.md)
- [responses](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/responses.md)
- [request lifecycle](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/request-lifecycle.md)
- [views](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/views.md)
- [helpers](https://github.com/dstrn-xyz/docs/blob/main/fundamentals/helpers.md)

## data management

- [database & models](https://github.com/dstrn-xyz/docs/blob/main/database/database.md)
- [migrations](https://github.com/dstrn-xyz/docs/blob/main/database/migrations.md)
- [query builder](https://github.com/dstrn-xyz/docs/blob/main/database/query-builder.md)
- [storage](https://github.com/dstrn-xyz/docs/blob/main/database/storage.md)

## frontend development

- [spa router](https://github.com/dstrn-xyz/docs/blob/main/frontend/spa-router.md)
- [websockets](https://github.com/dstrn-xyz/docs/blob/main/asynchronous/websockets.md)
- [components](https://github.com/dstrn-xyz/docs/blob/main/frontend/frontend-components.md)
- [reactivity](https://github.com/dstrn-xyz/docs/blob/main/frontend/reactivity.md)
- [frontend utilities](https://github.com/dstrn-xyz/docs/blob/main/frontend/frontend-utilities.md)
- [frontend pipeline](https://github.com/dstrn-xyz/docs/blob/main/frontend/frontend-pipeline.md)

## asynchronous processing

- [jobs and queues](https://github.com/dstrn-xyz/docs/blob/main/asynchronous/jobs-and-queues.md)
- [mail](https://github.com/dstrn-xyz/docs/blob/main/asynchronous/mail.md)
- [scheduling and commands](https://github.com/dstrn-xyz/docs/blob/main/asynchronous/scheduling-and-commands.md)

## other

- [cli](https://github.com/dstrn-xyz/docs/blob/main/other/cli.md)
- [testing](https://github.com/dstrn-xyz/docs/blob/main/other/testing.md)
- [localization](https://github.com/dstrn-xyz/docs/blob/main/other/localization.md)
- [logging and errors](https://github.com/dstrn-xyz/docs/blob/main/other/logging-and-errors.md)
- [deployment](https://github.com/dstrn-xyz/docs/blob/main/other/deployment.md)

## security

- [security](https://github.com/dstrn-xyz/docs/blob/main/security/security.md)
- [authentication](https://github.com/dstrn-xyz/docs/blob/main/security/authentication.md)
- [sessions](https://github.com/dstrn-xyz/docs/blob/main/security/sessions.md)
- [validation](https://github.com/dstrn-xyz/docs/blob/main/security/validation.md)

## native applications

- [getting started](https://github.com/dstrn-xyz/docs/blob/main/going-native/getting-started.md)
- [bridge plugins](https://github.com/dstrn-xyz/docs/blob/main/going-native/bridge-plugins.md)
- [build and distribution](https://github.com/dstrn-xyz/docs/blob/main/going-native/build-distribution.md)
- [simulation and debugging](https://github.com/dstrn-xyz/docs/blob/main/going-native/simulation-debugging.md)

<a name="contributing"></a>

# contributing

before contributing, understand that dframework is intentionally opinionated.

features that weaken architectural consistency, introduce alternate paradigms, or reduce framework control over the runtime will be rejected.

all contributions must align with the framework philosophy.

<a name="license"></a>

# license

[apache 2.0](https://github.com/dstrn-xyz/docs/blob/main/LICENSE)

developed by dstrn. copyright 2019-2026 dstrn.

trademark policy: [TRADEMARK.md](TRADEMARK.md)
