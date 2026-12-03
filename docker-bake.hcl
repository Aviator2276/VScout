# Builds both images for linux/amd64 (DOCKER.md).
#   docker buildx bake                     # local images vscout-web:local, vscout-api:local
#   TAG=v2.0.0 REGISTRY=ghcr.io/aviator2276 docker buildx bake --push
variable "REGISTRY" { default = "" }
variable "TAG" { default = "local" }
variable "GIT_SHA" { default = "dev" }

function "image" {
  params = [name]
  result = REGISTRY == "" ? "${name}:${TAG}" : "${REGISTRY}/${name}:${TAG}"
}

group "default" {
  targets = ["web", "api"]
}

target "_common" {
  platforms = ["linux/amd64"]
  labels = {
    "org.opencontainers.image.source"   = "https://github.com/Aviator2276/VScout"
    "org.opencontainers.image.revision" = GIT_SHA
  }
}

target "web" {
  inherits   = ["_common"]
  context    = "app"
  dockerfile = "Dockerfile"
  args       = { GIT_SHA = GIT_SHA }
  tags       = [image("vscout-web")]
}

target "api" {
  inherits   = ["_common"]
  context    = "backend"
  dockerfile = "Dockerfile"
  tags       = [image("vscout-api")]
}
