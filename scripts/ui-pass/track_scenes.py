"""Intermission miniatures. The first object in each scene is the track landmark.
Place the supporting props behind the same toy road used on the cup picker.
Each prop specifies model, centre X/Y, height, yaw, and maximum footprint.
"""

TRACKS = {
    'tidepool': (0, [
        ('grounded-trawler', -.09, .04, 1.12, -22, 1.36),
        ('lifeboat-station', .43, .22, .77, -78, .82),
        ('rock-sand', -.66, -.12, .23, -8, .38),
        ('rock-sand', .65, -.18, .16, 5, .28),
    ]),
    'cove': (0, [
        ('pirate-ship', .09, .12, 1.18, -68, 1.37),
        ('palm-tall', -.65, .05, 1, -18, .7),
        ('palm-tall', .76, -.05, .58, 18, .42),
        ('rock-sand', -.5, -.18, .13, 30, .32),
    ]),
    'driftwood': (0, [
        ('lighthouse-dune', .17, .14, 1.22, -79, 2.2),
        ('driftwood-forts', -.36, .02, .62, -78, .82),
        ('palm-tall', -.53, .41, .83, 25, .6),
        ('rock-sand', .62, -.17, .15, 20, .34),
    ]),
    'riptide': (0, [
        ('lifeguard-tower', -.04, .13, 1.22, -74, 1.71),
        ('surf-rack', .43, -.17, .5, -81, .59),
        ('palm-tall', -.65, .16, .91, -15, .55),
        ('palm-tall', .62, .31, .75, 12, .58),
    ]),
    'powder': (1, [
        ('snowman-field', -.14, -.04, 1.02, -77, .85),
        ('powder-peaks', .24, .45, 1.1, -11, 1.66),
        ('tree-snow-b', -.63, .18, .92, 0, .47),
        ('tree-snow-a', .57, -.09, .63, 24, .42),
    ]),
    'flurry': (1, [
        ('cocoa-hut', .05, -.01, .94, -71, 1.18),
        ('tree-snow-b', -.48, .35, 1.12, 0, .52),
        ('tree-snow-a', .6, .29, .89, 15, .47),
        ('tree-snow-a', -.66, -.15, .47, 15, .34),
    ]),
    'glacier': (1, [
        ('ice-pinnacles', .0, .27, 1.06, -40, 1.42),
        ('penguin-group', .3, -.12, .65, -77, .44),
        ('penguin-group', -.12, -.18, .45, -82, .36),
    ]),
    'avalanche': (1, [
        ('avalanche-peaks-east', -.07, .35, 1.18, 0, 1.61),
        ('road-keeper', -.15, -.06, .73, -64, 1.04),
        ('warning-sign', .59, -.15, .72, -78, .33),
        ('tree-snow-a', -.6, .18, 1.04, 16, .51),
        ('tree-snow-b', .47, .32, .81, 5, .47),
    ]),
    'ribbon': (2, [
        ('village-church', -.05, .16, 1.12, -62, 1.12),
        ('cottage-row', .4, -.04, .52, -75, .83),
        ('tree-oak', -.61, -.08, .68, 0, .52),
        ('farm-fence', -.22, -.31, .1, 90, .77),
    ]),
    'pretzel': (2, [
        ('treehouse', -.14, .19, 1.10, -108, 1.28),
        ('summer-camp', .4, -.12, .39, -65, .66),
        ('tree-oak', .62, .36, .52, 4, .38),
        ('farm-fence', -.31, -.29, .13, 90, .65),
    ]),
    'tangle': (2, [
        ('watermill', -.02, .17, 1.05, -62, 1.45),
        ('tree-oak', -.58, .26, .88, 0, .52),
        ('tree-cherry', .64, .25, .73, -22, .45),
        ('mill-logs', -.34, -.22, .22, -74, .44),
    ]),
    'cloverleaf': (2, [
        ('park-carousel', .02, .06, 1.16, -12, 1.68),
        ('tree-cherry', -.63, .23, .77, 5, .57),
        ('tree-cherry', .62, .31, .7, -15, .51),
    ]),
    'wash': (3, [
        ('split-hoodoo', -.12, .25, 1.13, -20, 1.25),
        ('dead-cottonwood', .51, -.06, .73, 22, .52),
        ('cactus-saguaro', -.69, -.13, .52, 7, .3),
        ('rock-sand', -.12, -.29, .14, -20, .29),
    ]),
    'gulch': (3, [
        ('headframe', .14, .13, 1.28, -40, 1.45),
        ('mine-portal', -.43, .12, .6, -63, .84),
        ('cactus-saguaro', -.69, -.13, .6, 12, .31),
    ]),
    'crag': (3, [
        ('rimrock-mitten', .14, .42, .95, -14, 1.07),
        ('windpump', -.36, .02, 1.22, -67, 1.53),
        ('ranch', .34, .2, .71, -68, 1.21),
        ('cactus-saguaro', -.72, .04, .54, -13, .35),
        ('farm-fence', .13, -.3, .14, 90, .78),
    ]),
    'sidewinder': (3, [
        ('drilling-rig', -.14, .2, 1.26, -85, 1.36),
        ('tank-farm', .43, .09, .72, -22, .86),
        ('cactus-saguaro', -.69, -.11, .65, 20, .36),
    ]),
    'skysnake': (4, [
        ('snake-jaws', .08, .15, 1.11, 161, 1.14),
        ('dice-tower', -.57, .02, .87, 12, .53),
        ('stacking-rings', .66, -.09, .59, 0, .39),
    ]),
    'skyline': (4, [
        ('block-towers', -.22, .23, 1.11, -21, 1.0),
        ('block-minster', .37, .12, .94, 13, 1.04),
        ('block-street', -.19, -.19, .45, -73, 1.07),
    ]),
    'helix': (4, [
        ('marble-tower', .05, .11, 1.18, -57, 1.19),
        ('stacking-rings', -.58, -.05, .68, 0, .48),
        ('spinning-top', .65, -.11, .44, 9, .4),
    ]),
    'gauntlet': (4, [
        ('castle-gate', -.07, .3, 1.23, 12, 1.5),
        ('toy-dragon', .36, -.14, .72, 110, .82),
        ('castle-watchtower', -.61, -.01, .73, -14, .74),
    ]),
}


def include(model, name):
    if model == 'lighthouse-dune':
        return name == 'light' or 'lamp' in name or 'pennant' in name
    if model == 'snowman-field':
        return name.endswith('snowman1')
    if model == 'penguin-group':
        return 'waddle+watch' in name and '#1' in name
    if model in ('powder-peaks', 'avalanche-peaks-east'):
        return name == 'drape_peak0'
    return name != 'drape_floor' and not name.startswith('anim_path')
