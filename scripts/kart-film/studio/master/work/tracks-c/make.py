import sys; sys.path[:0] = ['master/work/tracks-c', 'master/work/finish-d/scripts']
from pre import p; from enc import enc
enc('tracks-c', 30, [p(f) for f in range(30, 342)])
