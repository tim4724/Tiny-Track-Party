"""What each card says about its clip's weak side: one plain sentence for the owner, other clips by the name on their card.
The one source of these texts: the deliver scripts read them, and   python3 scratch/studio/crew-room/weak.py   writes them into every clip.json."""
import json, os
WEAK = {
 'start-a': "Theo is small in the picture once he has driven ahead.",
 'start-b': "Nobody slips on the banana here; that happens in 'The banana comes back'.",
 'start-c': "The busiest of the starts, and Mia is small while the monster truck crosses the bridge.",
 'join-a': "Mia's thumb hides half of the button when she taps Join race.",
 'join-b': "All of it is one wide picture, so Leo's phone is small when he taps Join race.",
 'join-c': "There are no hands, only a drawn phone and a mark where she taps.",
 'join-d': "No phone is seen; only the text says what to do with the code.",
 'steer-a': "The kart hardly turns in the picture; the road and the bar show the steering.",
 'steer-b': "Theo drives alone, with no other kart in sight.",
 'steer-c': "The first second is mostly phone, with the race out of focus behind it.",
 'steer-d': "There are no hands on the phone.",
 'trouble-b': "Some rivals drive the same cars as the four friends, so a second blue kart is about.",
 'trouble-c': "The shortest of the three, and the karts are small until they reach the puddle.",
 'together-a': "It ends on the same living room and hands as 'Out of the TV' and 'The same game everywhere'.",
 'together-b': "The phones and the four pictures are small, so what Leo's tap does is easy to miss.",
 'together-c': "It has no text and no living room: only the countdown shows that one to four can play.",
 'together-d': "The hands come in only after about two seconds, and the last picture is the same as in 'The same game everywhere'.",
 'tracks-b': "Before the jump there is half a second of mostly road and sky, and after it the karts are small.",
 'tracks-c': "It has the quickest cuts of all, about a second for each world, and Mia mostly drives alone.",
 'finish-c': "Four small pictures at once, so it is harder to see who wins than in the other finishes.",
 'where-a': "Nobody plays in the picture on the two TVs: they show the start screen, and it is quiet there but for one join sound.",
 'where-b': "It shows one browser and one TV, not two different TVs, and it ends on the same picture as 'Out of the TV'.",
 'where-c': "It needs its text; without it there is only a road by the sea.",
 'end-a': "The race goes on behind the address, so it is less calm to read than the other end cards.",
 'end-b': "The game is silent on this screen, so only the music is heard.",
 'end-c': "The game is silent on this screen, so only the music is heard.",
 'end-d': "The code opens the website, not a running party.",
}
if __name__ == '__main__':
    D = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'clips')
    for id, t in WEAK.items():
        p = f'{D}/{id}/clip.json'; j = json.load(open(p))
        if j['weak'] != t: j['weak'] = t; json.dump(j, open(p, 'w'), indent=1, ensure_ascii=False); print(id)
