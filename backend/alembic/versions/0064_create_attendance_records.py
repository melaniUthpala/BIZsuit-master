"""Create tenant-scoped attendance records.

Revision ID: 0064
Revises: 0063
"""
from alembic import op
import sqlalchemy as sa
from app.db.rls import enable_tenant_rls

revision = "0064"
down_revision = "0063"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.create_table(
        "attendance_records",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("staff_id", sa.UUID(), nullable=False),
        sa.Column("work_date", sa.Date(), nullable=False),
        sa.Column("clock_in", sa.DateTime(), nullable=False),
        sa.Column("clock_out", sa.DateTime(), nullable=True),
        sa.Column("status", sa.String(length=20), server_default="present", nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
        sa.Column("tenant_id", sa.UUID(), nullable=False),
        sa.ForeignKeyConstraint(["staff_id"], ["users.id"], name=op.f("fk_attendance_records_staff_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_attendance_records")),
        info={"rls": "tenant"},
    )
    op.create_index("ix_attendance_records_tenant_id", "attendance_records", ["tenant_id"])
    op.create_index("ix_attendance_tenant_staff_date", "attendance_records", ["tenant_id", "staff_id", "work_date"])
    enable_tenant_rls("attendance_records")

def downgrade() -> None:
    op.drop_index("ix_attendance_tenant_staff_date", table_name="attendance_records")
    op.drop_index("ix_attendance_records_tenant_id", table_name="attendance_records")
    op.drop_table("attendance_records")
