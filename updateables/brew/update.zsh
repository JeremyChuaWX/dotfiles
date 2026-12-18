# Homebrew's formulae and casks.
module brew os=macos needs=brew

brew:update() {
    brew update
    brew upgrade --formula -y
    brew upgrade --cask --greedy -y
}

brew:cleanup() {
    brew autoremove
    brew cleanup --prune=all
}
