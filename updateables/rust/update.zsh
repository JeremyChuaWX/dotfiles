# The rust toolchains, and rustup itself.
module rust needs=rustup

rust:update() {
    rustup update
}
