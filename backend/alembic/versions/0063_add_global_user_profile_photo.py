"""add optional global user profile photo

Revision ID: 0063
Revises: 0062
"""
from alembic import op
import sqlalchemy as sa

revision = '0063'
down_revision = '0062'
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.add_column('global_users', sa.Column('profile_photo', sa.Text(), nullable=True))

def downgrade() -> None:
    op.drop_column('global_users', 'profile_photo')
