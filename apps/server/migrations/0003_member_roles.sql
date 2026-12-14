-- Organization roles are a closed set. Checks run in the same SQLite write statement for the
-- server's own paths and Better Auth alike. Editors are not seat-limited (ADR 0008).
CREATE TRIGGER member_role_insert BEFORE INSERT ON member
WHEN NEW.role IS NULL OR NEW.role NOT IN ('owner','admin','editor','reviewer','viewer')
BEGIN SELECT RAISE(ABORT, 'rfstudio_invalid_member_role'); END;
CREATE TRIGGER member_role_update BEFORE UPDATE OF role, organization_id ON member
WHEN NEW.role IS NULL OR NEW.role NOT IN ('owner','admin','editor','reviewer','viewer')
BEGIN SELECT RAISE(ABORT, 'rfstudio_invalid_member_role'); END;

CREATE TRIGGER invitation_role_insert BEFORE INSERT ON invitation
WHEN NEW.role IS NULL OR NEW.role NOT IN ('owner','admin','editor','reviewer','viewer')
BEGIN SELECT RAISE(ABORT, 'rfstudio_invalid_member_role'); END;
CREATE TRIGGER invitation_role_update BEFORE UPDATE OF role, organization_id ON invitation
WHEN NEW.role IS NULL OR NEW.role NOT IN ('owner','admin','editor','reviewer','viewer')
BEGIN SELECT RAISE(ABORT, 'rfstudio_invalid_member_role'); END;
