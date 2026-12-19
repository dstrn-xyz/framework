/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * audio plugin: ios native implementation
 * single url load, avplayer with media session metadata and setRate
 * matches core/native/plugins/audio/index.js method names
 */

import Foundation
import AVFoundation
import MediaPlayer
import UIKit

final class AudioPlugin {
    weak var bridge: Bridge?
    private var player: AVPlayer?
    private var playerItem: AVPlayerItem?

    init(bridge: Bridge?) {
        self.bridge = bridge
    }

    func handle(method: String, params: [String: Any], callId: String) {
        switch method {
        case "load":
            guard let urlStr = params["url"] as? String, let url = URL(string: urlStr) else {
                bridge?.reject(callId: callId, error: "audio: load requires a url string")
                return
            }
            AudioPlugin.setupSession()
            cleanup()
            let asset = AVURLAsset(url: url, options: [
                "AVURLAssetHTTPHeaderFieldsKey": ["Range": "bytes=0-"]
            ])
            let item = AVPlayerItem(asset: asset)
            playerItem = item
            player = AVPlayer(playerItem: item)
            player?.automaticallyWaitsToMinimizeStalling = true
            bridge?.resolve(callId: callId, result: true)

        case "play":
            player?.play()
            bridge?.resolve(callId: callId, result: true)

        case "pause":
            player?.pause()
            bridge?.resolve(callId: callId, result: true)

        case "resume":
            player?.play()
            bridge?.resolve(callId: callId, result: true)

        case "seek":
            guard let seconds = params["seconds"] as? Double else {
                bridge?.reject(callId: callId, error: "audio: seek requires a seconds value")
                return
            }
            let time = CMTime(seconds: seconds, preferredTimescale: 1000)
            player?.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
                self?.bridge?.resolve(callId: callId, result: true)
            }

        case "stop":
            player?.pause()
            cleanup()
            bridge?.resolve(callId: callId, result: true)

        case "setRate":
            guard let rate = params["rate"] as? Double else {
                bridge?.reject(callId: callId, error: "audio: setRate requires a rate value")
                return
            }
            let preservePitch = (params["preservePitch"] as? Bool) ?? false
            playerItem?.audioTimePitchAlgorithm = preservePitch ? .timeDomain : .varispeed
            player?.rate = Float(rate)
            bridge?.resolve(callId: callId, result: true)

        case "setMetadata":
            let title = params["title"] as? String
            let artist = params["artist"] as? String
            let album = params["album"] as? String
            let duration = params["duration"] as? Double
            let artwork = params["artwork"] as? String
            var nowPlayingInfo = [String: Any]()
            if let t = title { nowPlayingInfo[MPMediaItemPropertyTitle] = t }
            if let a = artist { nowPlayingInfo[MPMediaItemPropertyArtist] = a }
            if let al = album { nowPlayingInfo[MPMediaItemPropertyAlbumTitle] = al }
            if let d = duration { nowPlayingInfo[MPMediaItemPropertyPlaybackDuration] = d }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nowPlayingInfo
            if let art = artwork, let url = URL(string: art) {
                DispatchQueue.global(qos: .utility).async {
                    if let data = try? Data(contentsOf: url), let image = UIImage(data: data) {
                        DispatchQueue.main.async {
                            var currentInfo = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [String: Any]()
                            currentInfo[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                            MPNowPlayingInfoCenter.default().nowPlayingInfo = currentInfo
                        }
                    }
                }
            }
            bridge?.resolve(callId: callId, result: true)

        default:
            bridge?.reject(callId: callId, error: "audio: unknown method \(method)")
        }
    }

    private func cleanup() {
        player?.pause()
        player = nil
        playerItem = nil
    }

    private static func setupSession() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        try? AVAudioSession.sharedInstance().setActive(true)
    }
}
