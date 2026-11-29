-- Drop unused identity/address/procurement tables that have zero active callers
DROP TABLE IF EXISTS "PurchaseOrderItem";
DROP TABLE IF EXISTS "PurchaseOrder";
DROP TABLE IF EXISTS "Supplier";
DROP TABLE IF EXISTS "Address";
DROP TABLE IF EXISTS "RefreshToken";
