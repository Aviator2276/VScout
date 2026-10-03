import argparse
from datetime import timedelta
from getpass import getpass
from pathlib import Path

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from app.config import Settings
from app.db import make_engine, make_sessions
from app.models import LoginBucket, RefreshSession, RefreshToken, User
from app.security import generate_keys, password_hasher, utcnow


def read_password() -> str:
    password = getpass("Password (at least 12 characters): ")
    if len(password) < 12:
        raise ValueError("Password must have at least 12 characters")
    if password != getpass("Confirm password: "):
        raise ValueError("Passwords do not match")
    return password


def create_admin(session, username: str, display_name: str, password: str) -> User:
    user = User(
        username=username,
        display_name=display_name,
        password_hash=password_hasher.hash(password),
        role="admin",
    )
    session.add(user)
    session.flush()
    return user


def reset_password(session, username: str, password: str) -> None:
    user = session.scalar(
        select(User).where(User.username == username).with_for_update()
    )
    if user is None or user.role == "guest":
        raise ValueError("Account not found")
    user.password_hash = password_hasher.hash(password)
    user.auth_version += 1


def main():
    parser = argparse.ArgumentParser(prog="vscout")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("prune-auth")
    keys = commands.add_parser("init-auth-keys")
    keys.add_argument("directory", type=Path)
    create = commands.add_parser("create-admin")
    create.add_argument("username")
    create.add_argument("--display-name")
    reset = commands.add_parser("reset-password")
    reset.add_argument("username")
    args = parser.parse_args()
    if args.command == "init-auth-keys":
        try:
            generate_keys(args.directory)
        except FileExistsError:
            parser.exit(1, "Directory already exists; refusing to overwrite keys\n")
        print("Auth keys created; keep them private and back them up")
        return
    if args.command == "prune-auth":
        engine = make_engine(Settings())
        try:
            with make_sessions(engine).begin() as session:
                now = utcnow()
                session.execute(delete(LoginBucket).where(LoginBucket.resets_at < now))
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
