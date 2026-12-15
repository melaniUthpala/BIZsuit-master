"""Add personal staff self-service to existing built-in staff roles.

Revision ID: 0067
Revises: 0066
"""
import json

from alembic import op
import sqlalchemy as sa

revision = "0067"
down_revision = "0066"
branch_labels = None
depends_on = None

_ROLE_KEYS = ("cashier", "waiter", "kitchen")


def _update_permissions(add: bool) -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, permissions FROM roles "
            "WHERE is_system IS TRUE AND key IN ('cashier', 'waiter', 'kitchen')"
        )
    ).mappings()
    for row in rows:
        permissions = list(row["permissions"] or [])
        if add and "staff.self" not in permissions:
            permissions.append("staff.self")
        elif not add and "staff.self" in permissions:
            permissions.remove("staff.self")
        else:
            continue
        bind.execute(
            sa.text("UPDATE roles SET permissions = CAST(:permissions AS json) WHERE id = :id"),
            {"permissions": json.dumps(permissions), "id": row["id"]},
        )


def upgrade() -> None:
    _update_permissions(add=True)


def downgrade() -> None:
    _update_permissions(add=False)
