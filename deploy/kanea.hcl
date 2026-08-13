# Example kanea spec for the playground. Adjust registry/domain to your node,
# then deploy via a kanea GitOps pipeline (rootless BuildKit builds both images
# from this repo — the multi-stage Dockerfiles are the build-stage test).
#
# Syntax follows the kanea README (v0.16 era); check `kanea plan` diagnostics
# against your kanea version before applying.

variables {
  # CI publishes both images to GHCR (public, pullable without credentials).
  # Point registry/image at your own build if you fork the pipeline.
  registry = "ghcr.io/m18h"
  domain   = "playground.example.com"
  replicas = 2
}

service "playground" {
  project = "playground"
  image   = "${registry}/kanea-playground:main"
  count   = replicas

  network {
    port "http" { container = 8080 }
  }

  expose {
    domains = ["${domain}"]
  }
}

# The wasm FaaS function. Built from wasm/wasi-http/Dockerfile (FROM scratch +
# /app.wasm). The module is JavaScript componentized with componentize-js, so it
# embeds a JS engine — give it more memory than a hand-rolled wasm module. With
# --base-domain set, trigger "http" {} gives it its own FQDN; without one it is
# served from the edge's functions port at /playground/playground-fn/.
function "playground-fn" {
  project = "playground"
  module  = "${registry}/kanea-playground-fn:main"

  trigger "http" {}

  resources { memory = 256 }
}
