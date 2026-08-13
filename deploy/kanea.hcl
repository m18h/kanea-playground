# kanea spec for the playground — build-from-source ("build stage") versions of
# both artifacts. Kanea's GitOps pipeline clones the repo and builds each image
# with rootless BuildKit; a `build` block wins over `image`/`module` at deploy,
# with the latter kept as the pre-first-build fallback (R8).
#
# Syntax verified against kanea's jobspec schema (spec_version 1, v1.6x). Run
# `kanea plan` against your node to get file/line diagnostics before applying.

spec_version = 1

variables {
  registry = "ghcr.io/m18h"
  domain   = "playground.example.com"
  replicas = 2
}

project "playground" {
  description = "Load-testing playground for kanea"

  # GitOps source for the builds. Kanea clones this repo and builds from it.
  git {
    url    = "https://github.com/m18h/kanea-playground.git"
    branch = "main"
    # Directory in the repo where the spec files live.
    path = "deploy/"
    # Private repos / push auth — reference secrets, never inline credentials:
    # auth_ref           = "secret:playground/github-deploy-key"
    # webhook_secret_ref = "secret:playground/github-webhook"
  }
}

service "playground" {
  project     = "playground"
  description = "Node web app: hostname dashboard + CPU/IO/stream/wasm endpoints"
  count       = replicas

  # Build the app image from source (multi-stage Dockerfile at the repo root).
  build {
    context = "."
    # dockerfile omitted -> auto-detected (Containerfile, then Dockerfile).
    target = "${registry}/kanea-playground"
    tag    = "${GIT_SHA_SHORT}"
    # cache_repo        = "${registry}/kanea-playground-cache"
    # Push credential (a docker config.json in the secrets store) — required to
    # push the built image to a private registry; GHCR public still needs auth.
    # registry_auth_ref = "secret:playground/ghcr-push"
  }

  task "app" {
    # Pre-first-build value; the pipeline-built image wins once a build runs.
    image = "${registry}/kanea-playground:main"

    env = {
      NODE_ENV = "production"
      # Point the app's /api/fn-proxy at the deployed function once it has a URL:
      # FUNCTION_URL = "http://playground-fn.playground.kanea"
    }

    resources {
      cpu    = 500   # MHz
      memory = 256   # MiB
    }
  }

  network {
    port "http" { container = 8080 }
  }

  expose {
    domains = ["${domain}"]
    # tls { mode = "acme" }   # omit and the node's --tls-default decides
  }

  health_check "http" {
    type     = "http"
    path     = "/healthz"
    port     = "http"
    interval = "10s"
    timeout  = "2s"
    failures = 3
  }

  # Autoscaling is one of the things this playground exercises.
  scaling {
    min = 2
    max = 8
    metric "cpu" { target = 70 }      # percent of resources.cpu
    metric "rps" { target = 300 }     # eBPF/L7 requests per second
    cooldown = "2m"
  }
}

function "playground-fn" {
  project     = "playground"
  description = "wasi-http FaaS function (JS via componentize-js)"

  # Build the function image from source. The Dockerfile lives at
  # wasm/wasi-http/Dockerfile but its build context is the repo root (it copies
  # package.json + wasm/wasi-http), hence context = ".".
  build {
    context    = "."
    dockerfile = "wasm/wasi-http/Dockerfile"
    target     = "${registry}/kanea-playground-fn"
    tag        = "${GIT_SHA_SHORT}"
    # registry_auth_ref = "secret:playground/ghcr-push"
  }

  # Pre-first-build fallback module (the CI-published image).
  module = "${registry}/kanea-playground-fn:main"

  trigger "http" {}

  # The JS module embeds SpiderMonkey — give it more room than a hand-rolled
  # wasm module (baseline is tens of MiB, and /hog needs headroom to grow).
  resources { memory = 256 }
}
