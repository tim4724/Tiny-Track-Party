"""check.py <id>: the delivered 4K against clips/<id>/v.mp4, every frame"""
import sys, json, subprocess; sys.path.insert(0, 'master/work/finish-d/scripts')
from cmp import *
id = sys.argv[1]; j = json.load(open(f'master/clips/{id}/clip.json')); F = clip(f'clips/{id}/v.mp4'); G = clip(f'master/clips/{id}/v.mp4'); o = j['first']; assert len(G) == j['frames'], len(G)
print(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries,r_frame_rate,avg_frame_rate,nb_read_frames', '-of', 'csv', f'master/clips/{id}/v.mp4'], capture_output=True, text=True).stdout)
R = []
for i in range(len(G)):
    f = o + i; r, m, d = line(f, G[i], F); R.append((f, *r, m, *d)); 
R = np.array(R); print('ssim min/mean', R[:, 2].min(), R[:, 2].mean(), 'worst', [(int(x[0]), round(x[2], 4)) for x in R[R[:, 2].argsort()][:8]])
bad = [int(x[0]) for x in R if x[2] <= max(x[1], x[3])]; print('neighbour fits as well or better:', bad); print('margin over neighbours min', (R[:, 2] - np.maximum(R[:, 1], R[:, 3])).min())
print('mad mean/max', R[:, 4].mean(), R[:, 4].max(), 'mean diff b g r', R[:, 5:].mean(0).round(2), 'max', abs(R[:, 5:]).max(0).round(2))
dup = lambda X, s: [s + i for i in range(1, len(X)) if abs(X[i].astype(int) - X[i - 1]).mean() < .02]; print('doubles 4K', dup(G, o), '720p', dup(F[o:o + len(G)], o))
