# Selector

Next-gen Record Party

1. desktop app, cross-platform distros built from a single codebase
2. manages a music library on local disk
3. plays audio locally
4. connect youtube and/or spotify accounts via app
5. connect beatport account via app
6. choose playlists to sync (youtube or spotify)
7. all records must be manually prepared
  7a. first seen in a synced playlist
  7b. create local record tracking the song with a unique id, linked to the playlist
  7c. find on beatport and automatically purchase and download (with whatever reasonable/required confirmation)
  7d. set metadata for the record's downloaded music file
8. metadata for each record confirms to these axioms 
  8a. the record comprises a series of beats at a given tempo, such that a grid us place fitting the audio perfectly into 1 beat = 1 grid square 
  8b. human expert sets the meter, e.g. 4/4 such that beats comprise repeating groups exhibiting patterns
  8c. human expert labels specific beats as Drops (when that beat is the first of a main section of music) and specific beats as Breaks (when the beat is the first in a segway), approximately a dozen labels in total.
  8d. One of the drops must be labeled the Prime Drop which should be the most excellent and signature drop of the record. The Prime Drop must have at least one Break before it and at least one Break after it. The break preceding the prime drop is always automatically considered the Preprime Break. The break following the prime drop is always automatically considered the Postprime Break
  8e. further insights about the structure of the record are extrapolated from the correlation of 8b,  8c, and 8d.
9. playback is based on a playlist and automatically mixes records overlapping ends based on these axioms
  9a. set a BPM ahead of time and stick to it; all records are pitch-preserving time-stretched to confirm to the target tempo.
  9b. at the start of playback, select the first record at random
  9c. when selecting each next record, exclude the most recently played 50% of the collection. 
  9d. each next record will be selected using the best available methods of analysis (which should be precached as a postprocessing phase of step 8) to avoid dysharmonic or cacphonous combination 
  9e. for each record, the Prime Drop will be played solo (no other record mixed over that moment)
  9f. for each record, the Preprime Break will occur at the exact instant of the Postprime Break of the preceding Record.
  9g. an intelligent 3-band isolating/killswitch equalizer will automatically calibrate to separare each record's frequencies into a logical Low, Mid, and High.
  9i. Between each next record's Prime Drop, transition from the preceding record to the next record, leveraging outputs of steps 9g, 9h, and 8e, such the transition is a choreographed procession of avoiding collision on any one of the three frequency bands of the outgoing and incoming record, e.g.,  surrounding a point of detected especially meaningful low-frequency pattern similarity between outgoing an incoming record, quickly fade out the Low frequencies of the outgoing record, then fade in the Low frequencies of the incoming record, such that we never hear the low frequencies of both record played at the same time. Note that high frequencies are the most forgiving of blending, and the lower the less forgiving.
10. the user interface during playback should be a truly next-gen DJ interface insofar as it showcases  everything aforementioned as prior art, so essentially everything a first gen DJ would do is now automatically done. The surface of this UI is specifically designed for a human being to modify the sounds live. if the human does absolutely nothing, it will still spund excellent. the baseline is perfect DJing. However I want a rich and excitingly touchable framework for the human to see a timeline assembled live moving from right to left (time shown past on the left, future on the right) the view should feature the audio waveform of the record showing the point of playback, as well as 100% of the metadata for each record, and all rivh insights from step 8e, all decisionmaking logic laid bare, all knobs laid bare, so a human can twiddle the knobs of the EQs or hit killswitchesnof effect or pitch dips or scratches or anything we can think of, also modifying the plan the we auto made, like after selecting the next track and deciding where the EQ changes and fades are gonna go, a human should be able to drag all the choices around, ncluding a "reroll" of track selection or manual track selection override, as long ss the next track isn't "locked in" meaning there isn't enough time before it starts playing
11. ability to direct playback to switch to another playlist (mixing a track from preceding playlist into a track from following playlist)
