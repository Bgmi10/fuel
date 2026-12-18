WITH tv AS (
    SELECT "branchId"
    FROM "TvDevice"
    WHERE "revokedAt" IS NULL
    ORDER BY "createdAt"
    LIMIT 1
),
people (n, name, gender, age, weight) AS (
    VALUES
    (1, 'Arjun Kumar', 'male', 28, 78.0),
    (2, 'Priya Raman', 'female', 26, 58.0),
    (3, 'Karthik S', 'male', 34, 84.0),
    (4, 'Divya M', 'female', 31, 63.0),
    (5, 'Ravi Chandran', 'male', 41, 90.0),
    (6, 'Meena K', 'female', 37, 66.0),
    (7, 'Vijay Kumar', 'male', 25, 72.0),
    (8, 'Ananya Sharma', 'female', 29, 55.0),
    (9, 'Suresh Babu', 'male', 45, 88.0),
    (10, 'Lakshmi Devi', 'female', 32, 61.0),
    (11, 'Rahul Raj', 'male', 30, 80.0),
    (12, 'Sneha Reddy', 'female', 27, 57.0),
    (13, 'Prakash M', 'male', 39, 85.0),
    (14, 'Kavya Nair', 'female', 24, 52.0),
    (15, 'Manoj Kumar', 'male', 36, 82.0),
    (16, 'Pooja Menon', 'female', 33, 64.0),
    (17, 'Ajay Krishna', 'male', 29, 76.0),
    (18, 'Nithya S', 'female', 28, 59.0),
    (19, 'Senthil Kumar', 'male', 42, 91.0),
    (20, 'Harini Raj', 'female', 35, 62.0),
    (21, 'Gokul R', 'male', 26, 74.0),
    (22, 'Deepa Mohan', 'female', 40, 68.0),
    (23, 'Surya Prakash', 'male', 31, 79.0),
    (24, 'Aishwarya K', 'female', 25, 54.0),
    (25, 'Dinesh Babu', 'male', 38, 86.0),
    (26, 'Ramya S', 'female', 30, 60.0),
    (27, 'Vasanth Kumar', 'male', 33, 81.0),
    (28, 'Shalini Devi', 'female', 29, 56.0),
    (29, 'Madhan Raj', 'male', 44, 89.0),
    (30, 'Swathi R', 'female', 27, 58.0)
)
INSERT INTO "Member" (
    id, name, phone, email, gender, age, weight,
    "branchId", "updatedAt"
)
SELECT
    'dummy-member-' || n,
    name,
    '90000000' || lpad(n::text, 2, '0'),
    'dummy' || n || '@test.local',
    gender,
    age,
    weight,
    tv."branchId",
    now() AT TIME ZONE 'UTC'
FROM people
CROSS JOIN tv
ON CONFLICT DO NOTHING;