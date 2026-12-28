-- Populates Ground Floor (Rooms 1-11, 3 beds, ₹2200) and 1st Floor (Rooms 12-27, 2 beds, ₹3500).
-- Includes sample boarders across both floors with mixed occupancy and food_opt_in choices.

USE santi_villa_pg;

INSERT INTO rooms (room_no, floor, max_beds, base_rent) VALUES
    ('1', 'Ground Floor', 3, 2200.00),
    ('2', 'Ground Floor', 3, 2200.00),
    ('3', 'Ground Floor', 3, 2200.00),
    ('4', 'Ground Floor', 3, 2200.00),
    ('5', 'Ground Floor', 3, 2200.00),
    ('6', 'Ground Floor', 3, 2200.00),
    ('7', 'Ground Floor', 3, 2200.00),
    ('8', 'Ground Floor', 3, 2200.00),
    ('9', 'Ground Floor', 3, 2200.00),
    ('10', 'Ground Floor', 3, 2200.00),
    ('11', 'Ground Floor', 3, 2200.00),
    ('12', '1st Floor', 2, 3500.00),
    ('13', '1st Floor', 2, 3500.00),
    ('14', '1st Floor', 2, 3500.00),
    ('15', '1st Floor', 2, 3500.00),
    ('16', '1st Floor', 2, 3500.00),
    ('17', '1st Floor', 2, 3500.00),
    ('18', '1st Floor', 2, 3500.00),
    ('19', '1st Floor', 2, 3500.00),
    ('20', '1st Floor', 2, 3500.00),
    ('21', '1st Floor', 2, 3500.00),
    ('22', '1st Floor', 2, 3500.00),
    ('23', '1st Floor', 2, 3500.00),
    ('24', '1st Floor', 2, 3500.00),
    ('25', '1st Floor', 2, 3500.00),
    ('26', '1st Floor', 2, 3500.00),
    ('27', '1st Floor', 2, 3500.00);

INSERT INTO boarders (name, phone, room_id, food_opt_in, pin_code, is_active) VALUES
    ('Ankit Sharma', '9830112201', (SELECT id FROM rooms WHERE room_no = '2'), TRUE, '2201', TRUE),
    ('Rakesh Das', '9830112202', (SELECT id FROM rooms WHERE room_no = '2'), FALSE, '2202', TRUE),
    ('Aarav Chatterjee', '9830112203', (SELECT id FROM rooms WHERE room_no = '3'), TRUE, '3301', TRUE),
    ('Rohan Sengupta', '9830112204', (SELECT id FROM rooms WHERE room_no = '3'), TRUE, '3302', TRUE),
    ('Siddharth Mukherjee', '9830112205', (SELECT id FROM rooms WHERE room_no = '3'), FALSE, '3303', TRUE),
    ('Anirban Roy', '9830112206', (SELECT id FROM rooms WHERE room_no = '4'), TRUE, '4401', TRUE),
    ('Pratik Banerjee', '9830112207', (SELECT id FROM rooms WHERE room_no = '4'), TRUE, '4402', TRUE),
    ('Koushik Mondal', '9830112208', (SELECT id FROM rooms WHERE room_no = '12'), TRUE, '1201', TRUE),
    ('Debashis Ghosh', '9830112209', (SELECT id FROM rooms WHERE room_no = '12'), FALSE, '1202', TRUE),
    ('Subham Basu', '9830112210', (SELECT id FROM rooms WHERE room_no = '13'), TRUE, '1301', TRUE);
