import argparse
from datetime import timedelta
from getpass import getpass
from pathlib import Path

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.account_sync import directory_payload, ensure_settings, publish
from app.config import Settings
from app.db import make_engine, make_sessions
from app.idempotency import prune_idempotency
from app.models import RefreshSession, RefreshToken, User
from app.reference_writes import lock_clock
from app.security import generate_keys, password_hasher, utcnow
from app.sync import prune_snapshots
from app.tba import ImportFailure, TBAClient, import_event


def read_password() -> str:
    password = getpass("Password (at least 12 characters): ")
    if len(password) < 12:
        raise ValueError("Password must have at least 12 characters")
    if password != getpass("Confirm password: "):
        raise ValueError("Passwords do not match")
    return password


def create_admin(session, username: str, display_name: str, password: str) -> User:
    lock_clock(session)
    user = User(
        username=username,
        display_name=display_name,
        password_hash=password_hasher.hash(password),
        role="admin",
    )
    session.add(user)
    session.flush()
    publish(session, "global", "user", directory_payload(user))
    ensure_settings(session, user.id)
    return user


def reset_password(session, username: str, password: str) -> None:
    lock_clock(session)
    user = session.scalar(
        select(User).where(User.username == username).with_for_update()
    )
    if user is None or user.role == "guest":
        raise ValueError("Account not found")
    user.password_hash = password_hasher.hash(password)
    user.auth_version += 1
    user.rev += 1
    session.flush()
    publish(session, "global", "user", directory_payload(user))


def main():
    parser = argparse.ArgumentParser(prog="vscout")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("prune-auth")
    commands.add_parser("prune-idempotency")
    commands.add_parser("prune-sync")
    tba = commands.add_parser("import-tba")
    tba.add_argument("event_key")
    tba.add_argument("--game-id", required=True)
    keys = commands.add_parser("init-auth-keys")
    keys.add_argument("directory", type=Path)
    create = commands.add_parser("create-admin")
    create.add_argument("username")
    create.add_argument("--display-name")
    reset = commands.add_parser("reset-password")
    reset.add_argument("username")
    args = parser.parse_args()
    if args.command == "import-tba":
        settings = Settings()
        if settings.tba_api_key is None:
            parser.exit(1, "TBA_API_KEY is required\n")
        engine = make_engine(settings)
        try:
            with TBAClient(settings.tba_api_key.get_secret_value()) as client:
                count = import_event(engine, client, args.event_key, args.game_id)
        except (ImportFailure, ValueError) as exc:
            parser.exit(1, f"{exc}\n")
        except SQLAlchemyError:
            parser.exit(1, "TBA import database failure; transaction rolled back\n")
        finally:
            engine.dispose()
        print(f"Imported {args.event_key}: {count} change-log records (HTTP sync only)")
        return
    if args.command == "init-auth-keys":
        try:
            generate_keys(args.directory)
        except FileExistsError:
            parser.exit(1, "Directory already exists; refusing to overwrite keys\n")
        print("Auth keys created; keep them private and back them up")
        return
    if args.command in ("prune-idempotency", "prune-sync"):
        engine = make_engine(Settings())
        try:
            with make_sessions(engine).begin() as session:
                count = (
                    prune_snapshots(session)
                    if args.command == "prune-sync"
                    else prune_idempotency(session)
                )
        finally:
            engine.dispose()
        print(f"Pruned {count} expired {args.command.removeprefix('prune-')} records")
        return
    if args.command == "prune-auth":
        engine = make_engine(Settings())
        try:
            with make_sessions(engine).begin() as session:
                now = utcnow()
                session.execute(
                    delete(RefreshSession).where(RefreshSession.expires_at < now)
                )
                session.execute(
                    update(RefreshToken)
                    .where(RefreshToken.used_at < now - timedelta(seconds=60))
                    .values(replacement=None)
                )
        finally:
            engine.dispose()
        print("Expired auth state pruned")
        return
    username = args.username.strip().lower()
    if not username or len(username) > 128:
        parser.error("Username must have 1–128 characters")
    engine = make_engine(Settings())
    try:
        password = read_password()
        with make_sessions(engine).begin() as session:
            if args.command == "create-admin":
                display_name = args.display_name or username
                if len(display_name) > 128:
                    raise ValueError("Display name must have at most 128 characters")
                create_admin(session, username, display_name, password)
            else:
                reset_password(session, username, password)
    except IntegrityError:
        parser.exit(1, "Account already exists or violates a database constraint\n")
    except ValueError as exc:
        parser.exit(1, f"{exc}\n")
    finally:
        engine.dispose()
    print("Account updated")


if __name__ == "__main__":
    main()
