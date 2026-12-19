"""Pit Pass miniatures, grouped in the same order as the cup picker."""

CUPS = {
    'beach': ('tidepool', 'cove', 'driftwood', 'riptide'),
    'snow': ('powder', 'flurry', 'glacier', 'avalanche'),
    'backyard': ('ribbon', 'pretzel', 'tangle', 'cloverleaf'),
    'canyon': ('wash', 'gulch', 'crag', 'sidewinder'),
    'rooftop': ('skysnake', 'skyline', 'helix', 'gauntlet'),
}

# Models from the toy kit. Each row gives the model, centre X/Y, width
# (longer horizontal side before yaw), vertical scale relative to that
# width, yaw in degrees and base Z. The platform radius is 1. Negative Z
# seats foundations and stilts that normally extend into the race terrain.
LANDMARKS = {
    'beach': [  # Beach tour
        ('set-pirate-ship', .079, -.198, .642, 1.102, -61, -.048),
        ('set-grounded-trawler', -.35291, -.14825, .38788, 1.38649, -46, -.08),
        ('set-lifeguard-tower', .251, .213, .448, 1.88, -74, -.023),
        ('palm-tall', .437, .194, .361, 1.365, 12, .003),
    ],
    'tidepool': [  # Slipway
        ('set-grounded-trawler', -.129, .031, .861, 1.357, -42, -.051),
        ('set-lifeboat-station', .344, .124, .401, 1.2, -70, -.012),
        ('rock-sand', -.466, -.229, .156, 1.16, 4, 0),
    ],
    'cove': [  # At anchor
        ('palm-tall', -.391, .109, .60055, 1.1603, 30, .003),
        ('set-pirate-ship', .06167, -.047, 1.15851, .99796, -52, -.048),
        ('rock-sand', -.43075, -.10963, .19953, 1.24952, 19, .009),
    ],
    'driftwood': [  # Light keeper
        ('palm-tall', -.459, .106, .388, 1.42, 8, .003),
        ('rock-sand', -.18985, -.288, .32233, .91512, -20, 0),
    ],
    'riptide': [  # Surf patrol
        ('set-lifeguard-tower', -.075, .1, .908, 1.82, -74, -.052),
        ('palm-tall', .47, .136, .498, 1.201, 28, .003),
        ('palm-tall', -.463, .162, .45374, 1.2773, -10, .003),
        ('set-surf-rack', .288, -.273, .457, 1.2, -55, -.005),
    ],

    'snow': [  # Snow tour
        ('set-cocoa-hut', .284, -.043, .503, 1.081, -66, -.014),
        ('set-snowman-field', -.218, -.086, .471, 1.014, -75, -.01509),
        ('set-penguin-group', .051, -.393, .2349, .97625, -65, .002),
        ('set-warning-sign', -.43, -.275, .178, 1.29, -68, 0),
    ],
    'powder': [  # Starting gates
        ('set-snowman-field', .01539, .02359, .63507, .98593, -60, -.01946),
        ('tree-snow-a', -.467, .189, .402, .94, 9, 0),
        ('tree-snow-b', .481, .119, .358, .914, 9, 0),
    ],
    'flurry': [  # Après-ski
        ('set-cocoa-hut', .035, -.121, .684, 1.016, -72, -.015),
        ('tree-snow-a', -.47, .048, .386, 1.17, 9, 0),
        ('tree-snow-b', .478, .156, .32, 1.04, 9, 0),
    ],
    'glacier': [  # Penguin family
        ('set-ice-pinnacles', -.00679, .263, .785, 1.96, -53, -.043),
        ('set-penguin-group', -.345, -.221, .33766, .97771, -63, .002),
        ('set-penguin-group', .28, -.23, .30518, .97831, -106, .002),
        ('set-penguin-group', -.00306, -.398, .20086, .97625, -65, .002),
    ],
    'avalanche': [  # Alpine garage
        ('set-road-keeper', -.018, -.113, .897, 1.98, -71, -.023),
        ('tree-snow-a', -.47, .161, .302, 1.29, 9, 0),
        ('tree-snow-b', .481, .248, .302, 1.35, 9, 0),
    ],

    'backyard': [  # Windmill village
        ('set-windmill', -.172, .286, .776, 1.313, -83, -.027),
        ('set-village-church', .346, .113, .396, 1.75, -69, -.02),
        ('set-tree-apple', -.488, -.178, .343, 1.121, 16, -.007),
        ('set-farm-fence', .008, -.414, .45, 1.7, 90, 0),
    ],
    'ribbon': [  # Blossom farm
        ('set-windmill', .096, .333, .938, 1.036, -82, -.027),
        ('set-cow-farm', .046, -.255, .584, 1.962, -56, -.003),
        ('set-tree-cherry', -.464, -.124, .468, .789, 16, 0),
    ],
    'pretzel': [  # Treetop clubhouse
        ('set-treehouse', -.118, .183, .9, .86, -92, -.008),
        ('set-tree-apple', .485, -.042, .379, 1.193, 16, -.0077),
        ('set-summer-camp', .225, -.279, .524, 1.51, -76, -.003),
        ('set-farm-fence', -.298, -.292, .38, 2.28, 90, 0),
    ],
    'tangle': [  # Mill pond
        ('set-watermill', .046, .152, .808, 1.345, -62, -.039),
        ('set-tree-apple', -.468, -.09, .402, 1.35, 16, -.00828),
        ('set-mill-logs', -.238, -.167, .283, 1.086, -63, -.006),
    ],
    'cloverleaf': [  # Carousel garden
        ('set-park-carousel', .026, .079, 1.038, 1.675, -16, -.018),
        ('set-tree-cherry', -.464, .068, .471, 1.021, 16, 0),
    ],

    'canyon': [  # Desert butte
        ('set-wash-butte', -.165, .061, .737, 1.535, 9, 0),
        ('set-rimrock-spires', .362, .118, .464, 1.914, -8, 0),
        ('set-cactus-saguaro', .474, -.198, .285, 1.137, 24, 0),
        ('set-cactus-saguaro', -.543, -.175, .189, 1.17, -8, 0),
    ],
    'wash': [  # Flowering cactus
        ('set-wash-butte', .086, .162, .71, 1.594, 7, -.02),
        ('set-cactus-saguaro', -.364, -.105, .437, .932, -14, 0),
        ('set-cactus-saguaro', .452, -.136, .287, .87, 14, 0),
    ],
    'gulch': [  # Gold rush
        ('set-mine-portal', -.08, .147, .779, 1.92, -91, -.007),
        ('set-railway-tank', .356, .095, .425, 1.52, -66, -.018),
        ('set-cactus-saguaro', -.49, -.119, .28709, .77904, 14, 0),
    ],
    'crag': [  # High country
        ('set-rimrock-mitten', .116, .336, .62, 2.044, -5, -.029),
        ('set-windpump', -.313, -.084, .716, 1.86, -66, -.1249),
        ('set-ranch', .154, -.19, .68, 1.842, -72, -.003),
        ('set-cactus-saguaro', .485, .104, .3156, .77904, 14, 0),
    ],
    'sidewinder': [  # Pump station
        ('set-drilling-rig', -.047, .113, .8, 1.885, -79, -.014),
        ('set-cactus-saguaro', -.475, -.2, .25, .914, 14, 0),
    ],

    'rooftop': [  # Toy town
        ('set-block-towers', -.20124, .16935, .6555, 1.30634, -19, 0),
        ('set-block-uptown', .227, .202, .45976, 1.45203, -79, 0),
        ('set-windup-robots', -.012, -.243, .47305, .92499, -104, 0),
        ('set-dice-tower', -.384, -.116, .20285, .72632, 12, 0),
    ],
    'skysnake': [  # House of cards
        ('set-card-house', .12335, .09644, .84754, .99347, 14, -.00076),
        ('set-dice-tower', -.405, -.11, .27823, .68172, -12, 0),
        ('set-game-pawns', .12013, -.31815, .59531, 1.7, -15, -.00046),
    ],
    'skyline': [  # Block towers
        ('set-block-towers', -.243, .207, .742, 1.231, -21, 0),
        ('set-block-minster', .255, .171, .624, 1.976, 13, 0),
        ('set-block-street', -.09, -.342, .597, 1.654, -73, 0),
    ],
    'helix': [  # Marble tower
        ('set-marble-tower', .025, .04, 1.21274, 1.12, -57, 0),
        ('set-stacking-rings', -.43, -.05, .32656, 1, 0, 0),
        ('set-spinning-top', .45, -.11, .37372, 1, 9, 0),
    ],
    'gauntlet': [  # Castle gate
        ('set-castle-gate', .056, .262, .923, 1.961, 12, 0),
        ('set-toy-dragon', .22, -.17, .72589, 1, 110, 0),
        ('set-castle-watchtower', -.387, -.144, .414, 1.97, -14, 0),
    ],
}


def include(model, name):
    """Keep the part of a race set that appears on the miniature."""
    if model == 'set-windup-robots':
        return '#0' in name or '#key0' in name
    if model == 'set-snowman-field':
        return name.endswith('snowman1')
    if model == 'set-penguin-group':
        return 'waddle+watch' in name and '#1' in name
    if model in ('set-wash-butte', 'set-rimrock-spires'):
        return name.startswith('rock')
    return not name.startswith(('anim_path', 'drape_floor', 'drape_turf', 'drape_foot',
                                'drape_scree', 'drape_grade', 'drape_rubble'))
