"""Create tenant-scoped payroll entries.

Revision ID: 0066
Revises: 0065
"""
from alembic import op
import sqlalchemy as sa
from app.db.rls import enable_tenant_rls

revision = "0066"
down_revision = "0065"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.create_table(
        "payroll_entries",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("staff_id", sa.UUID(), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("base_salary", sa.Numeric(12, 2), nullable=False),
        sa.Column("overtime_hours", sa.Numeric(8, 2), server_default="0", nullable=False),
        sa.Column("overtime_rate", sa.Numeric(12, 2), server_default="0", nullable=False),
        sa.Column("bonus", sa.Numeric(12, 2), server_default="0", nullable=False),
        sa.Column("deductions", sa.Numeric(12, 2), server_default="0", nullable=False),
        sa.Column("currency", sa.String(8), server_default="LKR", nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("status", sa.String(20), server_default="draft", nullable=False),
        sa.Column("paid_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("now()"), nullable=False),
        sa.Column("tenant_id", sa.UUID(), nullable=False),
        sa.ForeignKeyConstraint(["staff_id"], ["users.id"], name=op.f("fk_payroll_entries_staff_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payroll_entries")),
        sa.UniqueConstraint("tenant_id", "staff_id", "period_start", "period_end", name="uq_payroll_staff_period"),
        info={"rls": "tenant"},
    )
    op.create_index("ix_payroll_entries_tenant_id", "payroll_entries", ["tenant_id"])
    op.create_index("ix_payroll_tenant_period", "payroll_entries", ["tenant_id", "period_start", "period_end"])
    enable_tenant_rls("payroll_entries")

def downgrade() -> None:
    op.drop_index("ix_payroll_tenant_period", table_name="payroll_entries")
    op.drop_index("ix_payroll_entries_tenant_id", table_name="payroll_entries")
    op.drop_table("payroll_entries")
