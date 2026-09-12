def main() -> None:
    from migrate import migrate_layout
    migrate_layout()  # move old flat layout into data/ before VLC bootstrap

    from ui.bootstrap_dialog import run_bootstrap_if_needed

    if not run_bootstrap_if_needed():
        return

    from core.vlc_bootstrap import configure_vlc_runtime
    configure_vlc_runtime()

    import vlc  # noqa: F401 — verify libvlc loads
    _ = vlc.Instance()

    from app import App
    App().mainloop()


if __name__ == "__main__":
    main()
